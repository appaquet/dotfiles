{ pkgs }:

# Smoke test for the packaged command: it serves the requested folder with the
# right mode for each path, opens a public tunnel only when asked, and leaves no
# child process behind. cloudflared is replaced by a local fake so the check
# stays offline; the per-route protocol cases live in the Bun test suite. The
# `show-me` agent command is exercised against a comment file with no server running.
let
  fakeCloudflared = pkgs.writeShellApplication {
    name = "cloudflared";

    runtimeInputs = [ pkgs.coreutils ];

    text = ''
      printf '%s\n' \
        '2026-09-23T16:06:02Z INF |  Your quick Tunnel has been created! Visit it at (it may take some time to be reachable):  |' \
        '2026-09-23T16:06:02Z INF |  https://check-fixture-quick-tunnel.trycloudflare.com                        |' >&2

      while :; do
        sleep 1
      done
    '';
  };

  # A tunnel that dies before reporting a URL must not take the server down with it.
  fakeDeadCloudflared = pkgs.writeShellApplication {
    name = "cloudflared";

    text = ''
      echo 'cloudflared: failed to connect to the edge' >&2
      exit 1
    '';
  };

  # Records hc invocations to verify label set/clear lifecycle without a live core.
  fakeHc = pkgs.writeShellApplication {
    name = "hc";

    runtimeInputs = [ pkgs.coreutils ];

    text = ''
      printf '%s\n' "$*" >> "$FAKE_HC_LOG"

      if [ -n "''${FAKE_HC_FAIL:-}" ]; then
        exit 1
      fi
    '';
  };

  bundle = import ../tools/show-me/build.nix { inherit pkgs; };

  showMe = import ../tools/show-me/show-me.nix { inherit pkgs; };

  testShowMeServe = pkgs.callPackage ../tools/show-me/show-me-serve.nix {
    pkgs = pkgs // {
      cloudflared = fakeCloudflared;
    };
  };

  testShowMeServeDeadTunnel = pkgs.callPackage ../tools/show-me/show-me-serve.nix {
    pkgs = pkgs // {
      cloudflared = fakeDeadCloudflared;
    };
  };
in
pkgs.runCommand "show-me-serve-check"
  {
    nativeBuildInputs = [
      testShowMeServe
      showMe
      pkgs.bun
      pkgs.coreutils
      pkgs.curl
      pkgs.gnugrep
      pkgs.jujutsu
      pkgs.unixtools.ps
    ];
  }
  ''
    set -eu

    served="$TMPDIR/served"
    mkdir -p "$served/docs"
    printf 'show-me-serve-check-payload\n' >"$served/hello.txt"
    printf '# Notes\n\nCheck document.\n' >"$served/docs/notes.md"
    printf '<h1>artifact</h1>\n' >"$served/artifact.html"

    # A jj fixture with one unreviewed change; the build jj is only used to create it,
    # so the served command is started without jj on PATH and must bring its own jj and jj-unreviewed-base.
    export HOME="$TMPDIR/home" JJ_USER="Check" JJ_EMAIL="check@example.com"
    mkdir -p "$HOME"
    jj_repo="$TMPDIR/jj-repo"
    mkdir -p "$jj_repo"
    printf 'base\n' >"$jj_repo/base.txt"
    ( cd "$jj_repo" && jj git init . && jj commit -m base ) >/dev/null 2>&1
    printf 'agent\n' >"$jj_repo/agent.txt"
    ( cd "$jj_repo" && jj describe -m 'unreviewed: agent work' ) >/dev/null 2>&1

    fail() {
      echo "$1" >&2

      if [ -n "${"log:-"}" ] && [ -f "${"log:-"}" ]; then
        cat "$log" >&2
      fi

      exit 1
    }

    # Snapshot first so the matcher cannot find its own command line.
    process_is_running() {
      ps -A -o args= >"$TMPDIR/processes" || fail "Could not inspect processes."
      grep -q -- "$1" "$TMPDIR/processes"
    }

    # Greps a captured body for a marker. Bodies are written to a file first:
    # piping into grep lets the reader exit at the first match, which truncates
    # the writer and can fail the build.
    expect_contains() {
      content="$1"
      marker="$2"
      message="$3"

      printf '%s' "$content" >"$TMPDIR/body"
      grep -q -- "$marker" "$TMPDIR/body" || fail "$message"
    }

    # Downloads a served path and checks its body contains a marker.
    expect_served() {
      url="$1"
      marker="$2"
      message="$3"

      curl -fsS --output "$TMPDIR/body" "$url" || fail "$message"
      grep -q -- "$marker" "$TMPDIR/body" || fail "$message"
    }

    # Follow the served module imports so a missing shared asset fails the smoke check,
    # regardless of which module the bundler puts target discovery in.
    expect_auto_feedback() {
      bun run - "$1" <<'JS' || fail "The packaged auto-feedback module or its dependencies could not load."
    const assets = new URL("/_show-me/", process.argv[2]);
    const stylesheet = new URL("feedback.css", assets);
    const modules = new Set([new URL("feedback-auto.js", assets).href]);
    const transpiler = new Bun.Transpiler({ loader: "js" });
    let code = "";

    for (const url of modules) {
      if (!url.startsWith(assets.href)) throw new Error("Nonlocal feedback import: " + url);
      const source = await fetchAsset(url, "text/javascript");
      code += source + "\n";
      for (const { path } of transpiler.scanImports(source)) modules.add(new URL(path, url).href);
    }

    for (const hook of ["showMeFeedback", "data-target-id", stylesheet.pathname]) {
      if (!code.includes(hook)) throw new Error("Auto-feedback does not include " + hook);
    }
    const css = await fetchAsset(stylesheet, "text/css");
    if (!css.includes(".smfb-launcher")) throw new Error("Feedback stylesheet is missing its launcher styles.");

    async function fetchAsset(url, mediaType) {
      const response = await fetch(url, { redirect: "error" });
      if (!response.ok) throw new Error("Could not load " + url + ": HTTP " + response.status);
      const contentType = response.headers.get("content-type");
      if (contentType?.split(";")[0] !== mediaType) throw new Error("Unexpected content type for " + url + ": " + contentType);
      const body = await response.text();
      if (!body.trim()) throw new Error("Empty asset: " + url);
      return body;
    }
    JS
    }

    # The reader shell and the includes load every library from the bundle, never a CDN.
    if grep -rlE 'cdn\.jsdelivr\.net|esm\.sh' ${bundle.assets} >"$TMPDIR/cdn-files"; then
      fail "The built assets reference a CDN: $(cat "$TMPDIR/cdn-files")"
    fi

    # Help and argument handling never start a server.
    "${testShowMeServe}/bin/show-me-serve" --help >"$TMPDIR/help.log" 2>&1
    grep -q 'Usage: show-me-serve \[--public\] \[--port <port>\] \[directory\]' "$TMPDIR/help.log" || fail "The help output does not show the usage line."
    grep -q 'defaults to the current one' "$TMPDIR/help.log" || fail "The help output does not document the default directory."
    grep -q -- '--public' "$TMPDIR/help.log" || fail "The help output does not document --public."
    grep -q -- '--port <port>  serve on this port' "$TMPDIR/help.log" || fail "The help output does not document --port."
    grep -q 'document reader' "$TMPDIR/help.log" || fail "The help output does not document the automatic modes."
    grep -q 'Serving' "$TMPDIR/help.log" && fail "The help path started serving."
    "${testShowMeServe}/bin/show-me-serve" -h >"$TMPDIR/short-help.log" 2>&1
    grep -q 'Usage: show-me-serve' "$TMPDIR/short-help.log" || fail "The short help flag did not print the usage line."

    if process_is_running 'server/serve.ts'; then
      fail "The help path left a server process behind."
    fi

    if "${testShowMeServe}/bin/show-me-serve" "$served" extra >"$TMPDIR/extra.log" 2>&1; then
      fail "Extra arguments were accepted."
    fi

    grep -q 'Usage: show-me-serve' "$TMPDIR/extra.log" || fail "Extra arguments did not print the usage hint."

    if "${testShowMeServe}/bin/show-me-serve" --nope "$served" >"$TMPDIR/unknown.log" 2>&1; then
      fail "An unknown option was accepted."
    fi

    grep -q "Unknown option '--nope'" "$TMPDIR/unknown.log" || fail "An unknown option did not report the expected message."

    if "${testShowMeServe}/bin/show-me-serve" "$TMPDIR/missing" >"$TMPDIR/missing.log" 2>&1; then
      fail "A missing directory was accepted."
    fi

    grep -q 'not an existing directory' "$TMPDIR/missing.log" || fail "A missing directory did not report the expected message."

    # Invalid or missing --port values are usage errors and never start a server.
    for bad_port in abc 0 70000 08; do
      status=0
      "${testShowMeServe}/bin/show-me-serve" --port "$bad_port" "$served" >"$TMPDIR/bad-port.log" 2>&1 || status=$?
      [ "$status" -eq 2 ] || fail "Port '$bad_port' exited with $status instead of 2."
      grep -q "Invalid port '$bad_port'" "$TMPDIR/bad-port.log" || fail "Port '$bad_port' did not report the expected message."
    done

    status=0
    "${testShowMeServe}/bin/show-me-serve" --port >"$TMPDIR/no-port.log" 2>&1 || status=$?
    [ "$status" -eq 2 ] || fail "A trailing --port exited with $status instead of 2."
    grep -q "Option '--port' needs a port number" "$TMPDIR/no-port.log" || fail "A trailing --port did not report the expected message."

    # Starts the command in the given mode, waits for the internal URL, checks the
    # generated index, an ordinary file, and the Markdown modes, stops it, and
    # asserts nothing survives.
    exercise() {
      mode="$1"
      log="$TMPDIR/$mode.log"

      # The cwd case proves the directory argument is optional: the command
      # serves the working directory when none is given.
      if [ "$mode" = "cwd" ]; then
        ( cd "$served" && exec show-me-serve >"$log" 2>&1 ) &
      elif [ "$mode" = "public" ]; then
        show-me-serve --public "$served" >"$log" 2>&1 &
      else
        show-me-serve "$served" >"$log" 2>&1 &
      fi

      tool_pid=$!

      internal_url=""
      for _ in $(seq 1 60); do
        internal_url=$(grep -oE 'http://[^ ]+/' "$log" 2>/dev/null | head -n 1 || true)

        if [ -n "$internal_url" ]; then
          break
        fi

        sleep 0.5
      done

      [ -n "$internal_url" ] || fail "No internal URL sentence was printed."

      # The tunnel URL arrives after the internal one, so wait for it here rather
      # than after the command has already been stopped.
      if [ "$mode" = "public" ]; then
        public_url=""
        for _ in $(seq 1 60); do
          public_url=$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$log" 2>/dev/null | head -n 1 || true)

          if [ -n "$public_url" ]; then
            break
          fi

          sleep 0.5
        done

        [ "$public_url" = "https://check-fixture-quick-tunnel.trycloudflare.com" ] || fail "Unexpected public URL '$public_url'."
      fi

      port=$(printf '%s' "$internal_url" | sed -n 's|^.*:\([0-9]\+\)/$|\1|p')
      [ -n "$port" ] || fail "Could not read a port from '$internal_url'."

      base="http://127.0.0.1:$port"

      # A wrong working directory in the command yields a 404 here.
      [ "$(curl -fsS "$base/hello.txt")" = "show-me-serve-check-payload" ] || fail "The served file content did not match."

      # The root URL is a generated index that links the served entries.
      index=$(curl -fsS "$base/")
      expect_contains "$index" 'href="/hello.txt"' "The root index does not link hello.txt."
      expect_contains "$index" 'href="/docs/"' "The root index does not link the docs directory."

      # Without a page request, files come back unchanged, HTML included.
      expect_served "$base/artifact.html" '<h1>artifact</h1>' "The HTML artifact was not served unchanged."
      [ "$(curl -fsS "$base/docs/notes.md")" = "$(printf '# Notes\n\nCheck document.')" ] || fail "Markdown without a page request did not return the source."

      # A browser page request returns the packaged reader for any file; raw mode returns the source.
      page=$(curl -fsS -H 'Accept: text/html,*/*;q=0.8' "$base/docs/notes.md")
      expect_contains "$page" 'class="smd-doc"' "A page request for Markdown did not return the packaged reader."
      page=$(curl -fsS -H 'Accept: text/html,*/*;q=0.8' "$base/hello.txt")
      expect_contains "$page" 'class="smd-doc"' "A page request for a text file did not return the packaged reader."
      [ "$(curl -fsS -H 'Accept: text/html' "$base/docs/notes.md?raw=1")" = "$(printf '# Notes\n\nCheck document.')" ] || fail "Raw Markdown did not match the source."

      # The file tree reports every root-relative file path.
      tree=$(curl -fsS "$base/_show-me/tree")
      expect_contains "$tree" '"docs/notes.md"' "The file tree is missing docs/notes.md."
      expect_contains "$tree" '"hello.txt"' "The file tree is missing hello.txt."

      # The packaged feedback asset is reachable under the reserved namespace.
      # The changes route runs the packaged jj and jj-unreviewed-base; outside a repository it reports none.
      [ "$(curl -fsS "$base/_show-me/changes?scope=working")" = '{"available":false}' ] || fail "A folder outside jj did not report no repository."

      if [ "$mode" = "private" ]; then
        # An empty PATH leaves only what the packaged command brings itself.
        env PATH="" ${testShowMeServe}/bin/show-me-serve --port "$((port + 1))" "$jj_repo" >"$TMPDIR/jj-serve.log" 2>&1 &
        jj_pid=$!

        for _ in $(seq 1 60); do
          if (exec 3<>"/dev/tcp/127.0.0.1/$((port + 1))") 2>/dev/null; then
            break
          fi

          sleep 0.5
        done

        changes=$(curl -fsS "http://127.0.0.1:$((port + 1))/_show-me/changes?scope=unreviewed") || fail "The changes route failed in a jj repository: $(cat "$TMPDIR/jj-serve.log")"
        kill -TERM "$jj_pid"
        wait "$jj_pid" 2>/dev/null || true
        expect_contains "$changes" '"files":\[{"path":"agent.txt","status":"added"}\]' "The packaged changes route did not report the unreviewed file: $changes"
      fi

      # The bundle's public entries and stylesheets keep stable names under the reserved namespace.
      expect_served "$base/_show-me/main.js" 'smd-text-line' "The reader bundle was not served."
      expect_served "$base/_show-me/feedback.js" 'mountFeedback' "The shared feedback asset was not served."
      expect_served "$base/_show-me/docs.css" 'smd-' "The reader stylesheet was not served."
      expect_served "$base/_show-me/diagrams.css" 'smdg' "The diagram stylesheet was not served."
      expect_auto_feedback "$base"

      # The diagram include reaches the diagram runtime through a content-hashed chunk.
      expect_served "$base/_show-me/diagrams-auto.js" 'DOMContentLoaded' "The one-line diagram entry was not served."
      diagrams_chunk=$(grep -oE 'chunk-[A-Za-z0-9]+\.js' "$TMPDIR/body" | head -n 1)
      [ -n "$diagrams_chunk" ] || fail "The one-line diagram entry imports no chunk."
      expect_served "$base/_show-me/$diagrams_chunk" 'smdg-diagram-' "The diagram runtime chunk was not served."

      # The reader's helper modules are bundled, not separate URLs.
      for retired in docs.js docs-kind.js docs-highlight.js diagrams.js; do
        status=$(curl -sS -o /dev/null -w '%{http_code}' "$base/_show-me/$retired")
        [ "$status" = 404 ] || fail "The retired asset $retired answered $status instead of 404."
      done

      if [ "$mode" != "public" ] && process_is_running cloudflared; then
        fail "The command started cloudflared without --public."
      fi

      process_is_running 'server/serve.ts' || fail "The running server was not visible to the process check."

      curl --max-time 10 -fsSN "$base/_show-me/events" >"$TMPDIR/events" 2>"$TMPDIR/events.err" &
      local stream_pid=$!
      for _ in $(seq 1 50); do
        grep -q '^data: sync' "$TMPDIR/events" && break
        sleep 0.1
      done
      grep -q '^data: sync' "$TMPDIR/events" || fail "The reader event stream did not connect."
      kill -TERM "$tool_pid"
      wait "$tool_pid" 2>/dev/null || true
      local stream_status=0
      wait "$stream_pid" || stream_status=$?
      # A terminated HTTP/1.1 chunked stream can end without its final chunk (curl 18).
      case "$stream_status" in
        0|18) ;;
        *) fail "Unexpected reader stream exit $stream_status after shutdown: $(cat "$TMPDIR/events.err")" ;;
      esac

      if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
        echo "Port $port is still listening after termination." >&2
        exit 1
      fi

      if process_is_running 'server/serve.ts' || process_is_running cloudflared; then
        echo "A child process survived termination." >&2
        exit 1
      fi
    }

    exercise private

    if grep -q 'trycloudflare' "$log"; then
      fail "The command opened a public tunnel without --public."
    fi

    exercise public
    exercise cwd

    # A tunnel that never reports a URL leaves the HTTP server serving internally.
    log="$TMPDIR/dead-tunnel.log"
    ${testShowMeServeDeadTunnel}/bin/show-me-serve --public "$served" >"$log" 2>&1 &
    tool_pid=$!

    internal_url=""
    for _ in $(seq 1 60); do
      internal_url=$(grep -oE 'http://[^ ]+/' "$log" 2>/dev/null | head -n 1 || true)

      if [ -n "$internal_url" ] && grep -q 'serving internally only' "$log"; then
        break
      fi

      sleep 0.5
    done

    [ -n "$internal_url" ] || fail "No internal URL sentence was printed without a tunnel."
    grep -q 'serving internally only' "$log" || fail "The command did not report internal-only serving."

    port=$(printf '%s' "$internal_url" | sed -n 's|^.*:\([0-9]\+\)/$|\1|p')
    [ -n "$port" ] || fail "Could not read a port from '$internal_url'."
    [ "$(curl -fsS "http://127.0.0.1:$port/hello.txt")" = "show-me-serve-check-payload" ] || fail "The server stopped serving after the tunnel failed."

    kill -TERM "$tool_pid"
    wait "$tool_pid" 2>/dev/null || true

    if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
      echo "Port $port is still listening after termination." >&2
      exit 1
    fi

    # Inside an hc terminal, show-me-serve sets the label on start and clears it on SIGTERM.
    hc_log="$TMPDIR/hc.log"
    : >"$hc_log"
    log="$TMPDIR/hc-label.log"
    HC_TERMINAL_ID=t99 FAKE_HC_LOG="$hc_log" PATH="${fakeHc}/bin:$PATH" \
      show-me-serve "$served" >"$log" 2>&1 &
    tool_pid=$!

    internal_url=""
    for _ in $(seq 1 60); do
      internal_url=$(grep -oE 'http://[^ ]+/' "$log" 2>/dev/null | head -n 1 || true)

      if [ -n "$internal_url" ]; then
        break
      fi

      sleep 0.5
    done

    [ -n "$internal_url" ] || fail "No internal URL sentence was printed in the hc-label test."
    port=$(printf '%s' "$internal_url" | sed -n 's|^.*:\([0-9]\+\)/$|\1|p')
    [ -n "$port" ] || fail "Could not read a port from '$internal_url' in the hc-label test."

    grep -Fxq "label t99 show-me.$port=$internal_url" "$hc_log" || fail "Expected hc label set call, got: $(cat "$hc_log")"

    kill -TERM "$tool_pid"
    wait "$tool_pid" 2>/dev/null || true

    grep -Fxq "label t99 show-me.$port=" "$hc_log" || fail "Expected hc label clear call, got: $(cat "$hc_log")"

    # A failing hc binary must never stop show-me-serve from serving.
    hc_fail_log="$TMPDIR/hc-fail.log"
    : >"$hc_fail_log"
    log="$TMPDIR/hc-fail-serve.log"
    HC_TERMINAL_ID=t99 FAKE_HC_LOG="$hc_fail_log" FAKE_HC_FAIL=1 PATH="${fakeHc}/bin:$PATH" \
      show-me-serve "$served" >"$log" 2>&1 &
    tool_pid=$!

    internal_url=""
    for _ in $(seq 1 60); do
      internal_url=$(grep -oE 'http://[^ ]+/' "$log" 2>/dev/null | head -n 1 || true)

      if [ -n "$internal_url" ]; then
        break
      fi

      sleep 0.5
    done

    [ -n "$internal_url" ] || fail "No internal URL sentence was printed when hc fails."
    port=$(printf '%s' "$internal_url" | sed -n 's|^.*:\([0-9]\+\)/$|\1|p')
    [ "$(curl -fsS "http://127.0.0.1:$port/hello.txt")" = "show-me-serve-check-payload" ] || fail "Server did not serve when hc failed."

    kill -TERM "$tool_pid"
    wait "$tool_pid" 2>/dev/null || true

    if grep -Fxq "label t99 show-me.$port=" "$hc_fail_log"; then
      fail "Should not attempt to clear a label that failed to set."
    fi

    # Waits for the internal URL in the current log and stores it in internal_url.
    await_internal_url() {
      internal_url=""
      for _ in $(seq 1 60); do
        internal_url=$(grep -oE 'http://[^ ]+/' "$log" 2>/dev/null | head -n 1 || true)

        if [ -n "$internal_url" ]; then
          return 0
        fi

        sleep 0.5
      done

      fail "No internal URL sentence was printed."
    }

    explicit_port=""
    for _ in $(seq 1 20); do
      candidate=$(shuf -i 10000-65535 -n 1)
      if ! (exec 3<>"/dev/tcp/127.0.0.1/$candidate") 2>/dev/null; then
        explicit_port="$candidate"
        break
      fi
    done
    [ -n "$explicit_port" ] || fail "Could not find a free port for the explicit-port test."

    # An explicit port is served as requested.
    log="$TMPDIR/explicit-port.log"
    show-me-serve --port "$explicit_port" "$served" >"$log" 2>&1 &
    tool_pid=$!
    await_internal_url

    case "$internal_url" in
      *":$explicit_port/") ;;
      *) fail "Expected the internal URL on port $explicit_port, got '$internal_url'." ;;
    esac

    [ "$(curl -fsS "http://127.0.0.1:$explicit_port/hello.txt")" = "show-me-serve-check-payload" ] || fail "The explicit port did not serve the file."

    # A taken explicit port fails clearly and leaves the running server alone.
    status=0
    show-me-serve --port "$explicit_port" "$served" >"$TMPDIR/taken-port.log" 2>&1 || status=$?
    [ "$status" -ne 0 ] || fail "A taken explicit port was accepted."
    grep -q "Port $explicit_port is already in use" "$TMPDIR/taken-port.log" || fail "A taken explicit port did not name the port: $(cat "$TMPDIR/taken-port.log")"
    [ "$(curl -fsS "http://127.0.0.1:$explicit_port/hello.txt")" = "show-me-serve-check-payload" ] || fail "The first server stopped serving after a taken-port attempt."

    kill -TERM "$tool_pid"
    wait "$tool_pid" 2>/dev/null || true

    # A restart on the same port succeeds right after the previous server stops.
    log="$TMPDIR/restart-port.log"
    show-me-serve --port "$explicit_port" "$served" >"$log" 2>&1 &
    tool_pid=$!
    await_internal_url
    [ "$(curl -fsS "http://127.0.0.1:$explicit_port/hello.txt")" = "show-me-serve-check-payload" ] || fail "The restarted server did not serve on port $explicit_port."

    kill -TERM "$tool_pid"
    wait "$tool_pid" 2>/dev/null || true

    if (exec 3<>"/dev/tcp/127.0.0.1/$explicit_port") 2>/dev/null; then
      fail "Port $explicit_port is still listening after the restart test."
    fi

    # The agent command reads and resolves comments with no server running.
    review="$TMPDIR/review"
    mkdir -p "$review/.show-me.local"
    printf 'Alpha beta.\n' >"$review/doc.md"
    cat >"$review/.show-me.local/comments.json" <<'JSON'
    {"v":2,"comments":[{"id":"c_aaaaaa","source":{"kind":"doc","path":"doc.md"},"target":{"kind":"section","id":"x","label":"Intro"},"quote":"Alpha beta","prefix":"","suffix":"","body":"Check this.","createdAt":"2026-12-02T14:00:00Z","status":"open","resolution":null},{"id":"c_bbbbbb","source":{"kind":"doc","path":"doc.md"},"target":{"kind":"section","id":"y","label":"Gone"},"quote":"vanished text","prefix":"","suffix":"","body":"Old.","createdAt":"2026-12-02T14:00:00Z","status":"open","resolution":null}]}
    JSON
    mkdir -p "$TMPDIR/cmd-cwd"
    ln -s "$review" "$TMPDIR/cmd-cwd/proj"

    ( cd "$TMPDIR/cmd-cwd" && show-me comments ) >"$TMPDIR/comments.out" 2>&1 || fail "show-me comments failed: $(cat "$TMPDIR/comments.out")"
    grep -q '^### Intro \[c_aaaaaa\]$' "$TMPDIR/comments.out" || fail "show-me comments does not list the open comment with its id."
    grep -q '^### Gone \[c_bbbbbb\] \[outdated\]$' "$TMPDIR/comments.out" || fail "show-me comments does not mark the outdated comment."

    ( cd "$TMPDIR/cmd-cwd" && show-me resolve c_aaaaaa --note 'Done.' ) >"$TMPDIR/resolve.out" 2>&1 || fail "show-me resolve failed: $(cat "$TMPDIR/resolve.out")"
    ( cd "$TMPDIR/cmd-cwd" && show-me comments ) >"$TMPDIR/comments.out" 2>&1
    if grep -q 'c_aaaaaa' "$TMPDIR/comments.out"; then
      fail "show-me comments still lists the resolved comment."
    fi

    if ( cd "$TMPDIR" && show-me comments ) >"$TMPDIR/noroot.out" 2>&1; then
      fail "show-me comments succeeded without a review root."
    fi
    grep -q -- '--root' "$TMPDIR/noroot.out" || fail "The missing-root error does not name --root."

    touch "$out"
  ''
