{
  home-manager,
  lib,
  nono,
  pkgs,
  upstreamPi,
}:

let
  # Loading a real npm-shaped extension exercises Pi's package discovery and
  # protects the Node runtime required by extensions that import node:sqlite.
  extensionFixture = pkgs.runCommand "pi-runtime-extension-fixture" { } ''
    mkdir -p "$out/extensions"
    cat >"$out/package.json" <<'JSON'
    {"name":"pi-runtime-extension-fixture","pi":{"extensions":["./extensions"]}}
    JSON
    cat >"$out/extensions/probe.ts" <<'TS'
    import { DatabaseSync } from "node:sqlite";

    export default function (pi: any) {
      const database = new DatabaseSync(":memory:");
      database.exec("CREATE TABLE smoke (value TEXT)");
      database.close();
      pi.registerCommand("smoke-probe", {
        description: "deterministic runtime smoke probe",
        handler: async () => {},
      });
    }
    TS
  '';

  libExtensions = import ../plugins/lib-extensions.nix { inherit pkgs; };

  productionHome = home-manager.lib.homeManagerConfiguration {
    inherit pkgs;
    modules = [
      ../module.nix
      {
        home = {
          username = "pi-runtime";
          homeDirectory = "/home/pi-runtime";
          stateVersion = "24.11";
        };
        dotfiles.pi.enable = true;
        dotfiles.pi.package = upstreamPi.override { useBun = false; };
      }
    ];
  };
  selectedPi = productionHome.config.dotfiles.pi.package;

  runtimeSmoke = pkgs.runCommand "pi-node-runtime-smoke" { nativeBuildInputs = [ pkgs.jq ]; } ''
    export HOME="$TMPDIR/home"
    export PI_CODING_AGENT_DIR="$HOME/.pi/agent"
    export PI_OFFLINE=1
    mkdir -p "$PI_CODING_AGENT_DIR"
    printf '%s\n' '{"packages":["${extensionFixture}"]}' >"$PI_CODING_AGENT_DIR/settings.json"

    printf '%s\n' '{"id":"probe","type":"get_commands"}' \
      | timeout 30 ${selectedPi}/bin/pi --mode rpc --no-session --no-approve \
      >"$HOME/response.jsonl"
    jq -s -e '
      any(.[].data.commands[]?; .name == "smoke-probe")
    ' "$HOME/response.jsonl"
    touch "$out"
  '';

  # scope-provider makes the first session of a process the scope host and
  # treats extensions loaded while it runs as sub-agent guests. That relies on
  # Pi finishing a session's shutdown before loading its replacement's
  # extensions; this fails on a Pi bump that reorders the two.
  sessionOrderFixture = pkgs.runCommand "pi-session-order-fixture" { } ''
    mkdir -p "$out/extensions"
    cat >"$out/package.json" <<'JSON'
    {"name":"pi-session-order-fixture","pi":{"extensions":["./extensions"]}}
    JSON
    cat >"$out/extensions/order.ts" <<'TS'
    import { appendFileSync } from "node:fs";

    export default function (pi: any) {
      const log = (event: string) => appendFileSync(process.env.ORDER_LOG!, `''${event}\n`);
      log("load");
      pi.on("session_start", (event: any) => log(`start-''${event.reason}`));
      pi.on("session_shutdown", () => log("shutdown"));
    }
    TS
  '';

  sessionOrderSmoke = pkgs.runCommand "pi-session-order-smoke" { } ''
    export HOME="$TMPDIR/home"
    export PI_CODING_AGENT_DIR="$HOME/.pi/agent"
    export PI_OFFLINE=1
    export ORDER_LOG="$HOME/order.log"
    mkdir -p "$PI_CODING_AGENT_DIR"
    printf '%s\n' '{"packages":["${sessionOrderFixture}"]}' >"$PI_CODING_AGENT_DIR/settings.json"

    # Keep stdin open until new_session answers: Pi exits on end of input.
    coproc PI { timeout 60 ${selectedPi}/bin/pi --mode rpc --no-session --no-approve 2>"$HOME/stderr.log"; }
    printf '%s\n' '{"id":"new","type":"new_session"}' >&"''${PI[1]}"
    while IFS= read -r line <&"''${PI[0]}"; do
      case "$line" in *'"id":"new"'*) break ;; esac
    done
    exec {PI[1]}>&-
    wait "$PI_PID" || true

    expected=$'load\nstart-startup\nshutdown\nload\nstart-new'
    if [ "$(head -n 5 "$ORDER_LOG")" != "$expected" ]; then
      echo "pi: unexpected session lifecycle order:" >&2
      cat "$ORDER_LOG" "$HOME/stderr.log" >&2
      exit 1
    fi
    touch "$out"
  '';

  # Verify requests at the provider boundary: a manual compaction does not
  # start a turn, and overflow retry includes the new note without a new prompt.
  projectCompactionSmoke = pkgs.runCommand "pi-project-compaction-smoke" { } ''
    export HOME="$TMPDIR/home"
    export PI_CODING_AGENT_DIR="$HOME/.pi/agent"
    export PI_OFFLINE=1
    mkdir -p "$PI_CODING_AGENT_DIR/extensions"
    ln -s ${../plugins/project-compaction.ts} "$PI_CODING_AGENT_DIR/extensions/project-compaction.ts"

    timeout 30 ${pkgs.nodejs}/bin/node --input-type=module <<'JS'
    import assert from "node:assert/strict";
    import {
      createAgentSession, ModelRuntime, SessionManager, SettingsManager,
    } from "${selectedPi}/lib/node_modules/@earendil-works/pi-coding-agent/dist/index.js";
    import {
      createAssistantMessageEventStream,
    } from "${selectedPi}/lib/node_modules/@earendil-works/pi-coding-agent/node_modules/@earendil-works/pi-ai/dist/index.js";

    const manager = SessionManager.inMemory();
    const activeSummary = () => manager.getBranch().findLast(entry => entry.type === "compaction");
    const runtime = await ModelRuntime.create({ refreshOnCreate: false });
    const work = [];
    let overflow = false;
    let summaries = 0;
    const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    const messageText = ({ content }) => typeof content === "string" ? content : content.map(p => p.text ?? "").join("");

    runtime.registerProvider("project-compaction-fixture", {
      api: "anthropic-messages", apiKey: "offline-fixture", baseUrl: "http://127.0.0.1:1",
      models: [{ id: "probe", name: "Probe", reasoning: false, input: ["text"], contextWindow: 32768, maxTokens: 1024, cost }],
      streamSimple(model, { messages }, options) {
        const isWork = options.sessionId === manager.getSessionId();
        const failed = isWork && overflow;
        if (isWork) {
          work.push(messages.map(messageText));
          overflow = false;
        }
        // The in-process response can land in the same millisecond as a compaction.
        const previous = activeSummary();
        const timestamp = Math.max(Date.now(), previous ? Date.parse(previous.timestamp) + 1 : 0);
        const output = {
          role: "assistant", content: [{ type: "text", text: isWork ? "Acknowledged" : "Fixture summary " + ++summaries }],
          api: model.api, provider: model.provider, model: model.id, timestamp,
          usage: { input: 128, output: 4, cacheRead: 0, cacheWrite: 0, totalTokens: 132, cost: { ...cost, total: 0 } },
          ...(failed ? { stopReason: "error", errorMessage: "context_length_exceeded: maximum context length exceeded" } : { stopReason: "stop" }),
        };
        const stream = createAssistantMessageEventStream();
        stream.push(failed ? { type: "error", reason: "error", error: output } : { type: "done", reason: "stop", message: output });
        return stream;
      },
    });

    // Retain enough of the overflowing turn to check its prompt's position on retry.
    const settings = SettingsManager.inMemory({ compaction: { enabled: true, keepRecentTokens: 220, reserveTokens: 1024 } });
    const { session, extensionsResult } = await createAgentSession({
      modelRuntime: runtime, model: runtime.getModel("project-compaction-fixture", "probe"),
      sessionManager: manager, settingsManager: settings, noTools: "all",
    });
    assert.deepEqual(extensionsResult.errors, []);
    await session.bindExtensions({});

    const query = label => label + ": " + "Fixture text long enough to compact. ".repeat(12).trimEnd();
    const isNote = text => text.includes("agentic-proj-docs # recovery-");
    const checkNote = (request, saved) => {
      assert.equal(request.filter(isNote).length, 1);
      const index = request.findIndex(isNote);
      assert.ok(request.slice(0, index).some(text => text.includes(saved.summary) && text.endsWith("</summary>")));
      assert.ok(request[index].includes("agentic-proj-docs # recovery-" + Date.parse(saved.timestamp)));
    };

    try {
      for (let i = 0; i < 3; i++) await session.prompt(query("Seed " + i));
      assert.equal(work.length, 3);
      assert.ok(work.every(request => !request.some(isNote)));

      await session.compact();
      const first = activeSummary();
      assert.equal(work.length, 3);
      await session.prompt(query("After manual compaction"));
      checkNote(work[3], first);
      assert.deepEqual(work[3].slice(-3), ["Acknowledged", work[3].find(isNote), query("After manual compaction")]);

      overflow = true;
      const retryPrompt = query("Overflow probe");
      await session.prompt(retryPrompt);
      const second = activeSummary();
      assert.notEqual(second.id, first.id);
      assert.equal(work.length, 6);
      checkNote(work[4], first);
      checkNote(work[5], second);
      assert.equal(work[4].findIndex(isNote), work[3].findIndex(isNote));
      assert.deepEqual(work[5].slice(-2), [work[5].find(isNote), retryPrompt]);
      assert.equal(work[4].filter(text => text === retryPrompt).length, 1);
      const savedPrompts = manager.getEntries().filter(entry =>
        entry.type === "message" && entry.message.role === "user" && messageText(entry.message) === retryPrompt);
      assert.equal(savedPrompts.length, 1);
      assert.ok(!manager.getEntries().some(entry => entry.customType === "project-compaction"));
    } finally {
      await session.dispose();
    }
    JS
    touch "$out"
  '';

  # Exercise both Home Manager loading paths and their relative ../lib imports.
  libExtensionsSmoke =
    pkgs.runCommand "pi-lib-extensions-smoke" { nativeBuildInputs = [ pkgs.jq ]; }
      ''
        export HOME="$TMPDIR/home"
        export PI_CODING_AGENT_DIR="$HOME/.pi/agent"
        export PI_OFFLINE=1
        mkdir -p "$PI_CODING_AGENT_DIR/extensions"
        ln -s ${libExtensions}/extensions/scope-provider.ts "$PI_CODING_AGENT_DIR/extensions/scope-provider.ts"
        printf '%s\n' '{"packages":["${libExtensions}/extensions/mode-switch.ts"]}' >"$PI_CODING_AGENT_DIR/settings.json"

        printf '%s\n' '{"id":"probe","type":"get_commands"}' \
          | timeout 30 ${selectedPi}/bin/pi --mode rpc --no-session --no-approve \
          >"$HOME/response.jsonl" 2>"$HOME/stderr.log" || { cat "$HOME/stderr.log" >&2; exit 1; }
        jq -s -e '
          [.[].data.commands[]?.name | select(. == "mode" or . == "scope")] | sort == ["mode", "scope"]
        ' "$HOME/response.jsonl" || { cat "$HOME/response.jsonl" "$HOME/stderr.log" >&2; exit 1; }
        touch "$out"
      '';

  # Nono cannot run inside the Nix build sandbox. This generated host smoke
  # validates the real profile, helper commands, wrapper, and secret boundary.
  fakeSecret = pkgs.writeText "pi-nono-smoke-secret" "expected-secret";
  fakePi = pkgs.writeShellScriptBin "pi" ''
    printf 'secret=%s\nnpm-version=%s\narg=%s\n' \
      "''${SMOKE_SECRET-}" "$(npm --version)" "$1" \
      >"$HOME/.pi/agent/nono-invocation"
  '';
  smokePkgs = pkgs.extend (_: _: { inherit nono; });
  smokeHome = home-manager.lib.homeManagerConfiguration {
    pkgs = smokePkgs;
    extraSpecialArgs.inputs'.llm-agents.packages.nono = nono;
    modules = [
      ../../../nono/default.nix
      ../module.nix
      {
        home = {
          username = "pi-smoke";
          homeDirectory = "/home/pi-smoke";
          stateVersion = "24.11";
        };
        dotfiles.pi = {
          enable = true;
          package = fakePi;
          settings.smoke = "generated";
          environment.SMOKE_SECRET.file = toString fakeSecret;
        };
        dotfiles.nono.enable = true;
        dotfiles.nono.profiles.pi = {
          meta.version = "1.0.0";
          extends = "coding-agent";
          filesystem = {
            allow = [
              "$HOME/.pi"
              "$HOME/.local/share/pi"
            ];
            read_file = [ (toString fakeSecret) ];
          };
          security.signal_mode = "allow_all";
          network.block = true;
        };
      }
    ];
  };
  packages = smokeHome.config.home.packages;
  nonoPi = lib.findFirst (package: lib.getName package == "nono-pi") null packages;
  maybePackages = builtins.filter (package: lib.hasPrefix "maybe" (lib.getName package)) packages;
  profileSource = name: smokeHome.config.home.file.".config/nono/profiles/${name}.json".source;

  nonoSmoke = pkgs.writeShellApplication {
    name = "pi-nono-smoke";
    runtimeInputs = [
      nono
      pkgs.coreutils
      pkgs.jq
    ]
    ++ maybePackages;
    text = ''
      test "$(uname -s)" = Linux
      # A private worktree prevents repository-local nono hooks from affecting
      # the result and keeps every runtime write under the disposable HOME.
      home="$(mktemp -d /var/tmp/pi-nono-smoke.XXXXXX)"
      trap 'rm -rf "$home"' EXIT HUP INT TERM
      mkdir -p "$home/.config/nono/profiles" "$home/.pi" "$home/.local/share/pi" "$home/work"
      cp ${profileSource "machine"} "$home/.config/nono/profiles/machine.json"
      cp ${profileSource "coding-agent"} "$home/.config/nono/profiles/coding-agent.json"
      cp ${profileSource "pi"} "$home/.config/nono/profiles/pi.json"
      cd "$home/work"

      HOME="$home" ${nonoPi}/bin/nono-pi smoke-argument
      jq -e '.smoke == "generated"' "$home/.pi/agent/settings.json"
      printf '%s\n' \
        'secret=expected-secret' \
        "npm-version=$(${pkgs.nodejs}/bin/npm --version)" \
        'arg=smoke-argument' \
        >"$home/expected"
      diff -u "$home/expected" "$home/.pi/agent/nono-invocation"
    '';
  };

  # --- auth.json merge smoke ---
  # The wrapper merges the sops-managed fragment into the live auth.json at
  # launch (managed providers win, pi-managed entries preserved) and must not
  # leak managed keys into the process environment.
  goodAuthFragment = pkgs.writeText "pi-auth-good-fragment" ''
    {"opencode-go":{"type":"api_key","key":"managed-opencode"},"cerebras":{"type":"api_key","key":"managed-cerebras"}}
  '';
  badAuthFragment = pkgs.writeText "pi-auth-bad-fragment" "not-a-json-object";

  # Stand-in pi that records the environment the wrapper passes on.
  authProbePi = pkgs.writeShellScriptBin "pi" ''
    printf 'OPENCODE_API_KEY=%s\n' "''${OPENCODE_API_KEY-}" >"$HOME/.pi/agent/auth-probe"
  '';

  mkAuthHome =
    fragment:
    home-manager.lib.homeManagerConfiguration {
      inherit pkgs;
      modules = [
        ../module.nix
        {
          home = {
            username = "pi-auth";
            homeDirectory = "/home/pi-auth";
            stateVersion = "24.11";
          };
          dotfiles.pi = {
            enable = true;
            package = authProbePi;
            authFile = toString fragment;
          };
        }
      ];
    };
  authWrapper =
    fragment: lib.findFirst (p: lib.getName p == "pi") null (mkAuthHome fragment).config.home.packages;

  authMergeSmoke = pkgs.runCommand "pi-auth-merge-smoke" { nativeBuildInputs = [ pkgs.jq ]; } ''
    set -e
    export HOME="$TMPDIR/home"
    mkdir -p "$HOME/.pi/agent"

    # Seed a pi-managed OAuth entry plus a stale managed key the fragment must
    # override.
    printf '%s\n' \
      '{"openai-codex":{"type":"oauth","access":"codex-at","refresh":"codex-rt","expires":1},"opencode-go":{"type":"api_key","key":"stale"}}' \
      >"$HOME/.pi/agent/auth.json"

    ${authWrapper goodAuthFragment}/bin/pi

    jq -e 'type == "object"' "$HOME/.pi/agent/auth.json"
    jq -e '.["opencode-go"].key == "managed-opencode"' "$HOME/.pi/agent/auth.json"
    jq -e '.cerebras.key == "managed-cerebras"' "$HOME/.pi/agent/auth.json"
    jq -e '.["openai-codex"].access == "codex-at"' "$HOME/.pi/agent/auth.json"
    test "$(cat "$HOME/.pi/agent/auth-probe")" = "OPENCODE_API_KEY="

    # A non-object fragment must fail loudly and leave auth.json untouched.
    home2="$TMPDIR/home2"
    mkdir -p "$home2/.pi/agent"
    printf '%s\n' '{"openai-codex":{"type":"oauth","access":"codex-at"}}' >"$home2/.pi/agent/auth.json"
    if HOME="$home2" ${authWrapper badAuthFragment}/bin/pi; then
      echo "pi: non-object auth fragment was accepted (expected failure)" >&2
      exit 1
    fi
    test "$(jq -r 'has("cerebras")' "$home2/.pi/agent/auth.json")" = "false"
    touch "$out"
  '';
in

assert nonoPi != null;

{
  inherit
    authMergeSmoke
    libExtensionsSmoke
    nonoSmoke
    projectCompactionSmoke
    runtimeSmoke
    sessionOrderSmoke
    ;
}
