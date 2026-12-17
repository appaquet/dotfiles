{ pkgs }:

# Behavioral tests for `herdr-codex-usage`: credential source selection, expiry stop, request
# construction through a recording curl stub, normalization, and secret non-disclosure. No real
# credentials or network are used.
let
  fakeCurl = pkgs.writeShellApplication {
    name = "curl";
    runtimeInputs = [ pkgs.coreutils ];
    text = ''
      printf '%s\n' "$*" > "$FAKE_CURL_ARGV"
      cat > "$FAKE_CURL_CONFIG"
      if [ "''${FAKE_CURL_EXIT:-0}" != 0 ]; then
        echo 'curl: (22) simulated request failure' >&2
        exit "$FAKE_CURL_EXIT"
      fi
      if [ -n "''${FAKE_CURL_BODY_FILE:-}" ]; then
        cat "$FAKE_CURL_BODY_FILE"
      fi
    '';
  };

  helper = import ../herdr-codex-usage.nix {
    pkgs = pkgs;
    curl = fakeCurl;
  };
in
pkgs.runCommand "herdr-codex-usage-unit-check"
  {
    nativeBuildInputs = [
      pkgs.coreutils
      pkgs.gnugrep
      pkgs.jq
      helper
    ];
  }
  ''
    set -eu

    helper=${helper}/bin/herdr-codex-usage
    work="$TMPDIR/work"
    mkdir -p "$work"
    export HOME="$work/home"
    export PI_CODING_AGENT_DIR="$work/pi"
    export CODEX_HOME="$work/codex"
    export TMPDIR="$work/run-tmp"
    mkdir -p "$HOME" "$PI_CODING_AGENT_DIR" "$CODEX_HOME" "$TMPDIR"

    stdout_file="$work/stdout"
    stderr_file="$work/stderr"
    argv_log="$work/argv"
    config_log="$work/config"
    status=0

    fail() {
      echo "FAIL: $1" >&2
      echo "--- status: $status" >&2
      echo "--- stdout:" >&2
      cat "$stdout_file" >&2 || true
      echo "--- stderr:" >&2
      cat "$stderr_file" >&2 || true
      echo "--- argv:" >&2
      cat "$argv_log" >&2 || true
      exit 1
    }

    make_jwt() {
      local payload_b64
      payload_b64=$(printf '%s' "$1" | base64 | tr -d '\n' | tr '+/' '-_' | tr -d '=')
      printf 'eyJhbGciOiJub25lIn0.%s.sig-%s' "$payload_b64" "$2"
    }

    fingerprint() {
      printf '%s' "$1" | sha256sum | cut -c1-8
    }

    expect_scope() {
      printf 'codex-%s' "$(fingerprint "$1")"
    }

    reset_auth() {
      rm -f "$PI_CODING_AGENT_DIR/auth.json" "$CODEX_HOME/auth.json"
    }

    auth_snapshot() {
      local file
      for file in "$PI_CODING_AGENT_DIR/auth.json" "$CODEX_HOME/auth.json"; do
        if [ -e "$file" ]; then
          sha256sum -- "$file"
        else
          printf 'absent %s\n' "$file"
        fi
      done
    }

    set_pi_codex() {
      local token=$1 expires=$2
      if [ $# -ge 3 ]; then
        jq -cn --arg token "$token" --argjson expires "$expires" --arg account "$3" \
          '{"openai-codex":{"type":"oauth","access":$token,"refresh":"refresh-marker","expires":$expires,"accountId":$account}}' \
          > "$PI_CODING_AGENT_DIR/auth.json"
      else
        jq -cn --arg token "$token" --argjson expires "$expires" \
          '{"openai-codex":{"type":"oauth","access":$token,"refresh":"refresh-marker","expires":$expires}}' \
          > "$PI_CODING_AGENT_DIR/auth.json"
      fi
    }

    set_pi_openai() {
      jq -cn --arg token "$1" --argjson expires "$2" \
        '{"openai":{"type":"oauth","access":$token,"refresh":"refresh-marker","expires":$expires}}' \
        > "$PI_CODING_AGENT_DIR/auth.json"
    }

    set_codex_cli() {
      jq -cn --arg token "$1" --arg account "$2" \
        '{"auth_mode":"chatgpt","OPENAI_API_KEY":null,"tokens":{"access_token":$token,"refresh_token":"refresh-marker","account_id":$account}}' \
        > "$CODEX_HOME/auth.json"
    }

    set_codex_cli_claim_only() {
      jq -cn --arg token "$1" \
        '{"auth_mode":"chatgpt","OPENAI_API_KEY":null,"tokens":{"access_token":$token}}' \
        > "$CODEX_HOME/auth.json"
    }

    set_codex_api_key() {
      jq -cn --arg key "$1" \
        '{"auth_mode":"apikey","OPENAI_API_KEY":$key,"tokens":{}}' \
        > "$CODEX_HOME/auth.json"
    }

    run_helper() {
      local response_file=$1 exit_code=0
      if [ $# -ge 2 ]; then exit_code=$2; fi
      rm -rf "$TMPDIR"
      mkdir -p "$TMPDIR"
      : > "$stdout_file"
      : > "$stderr_file"
      : > "$argv_log"
      : > "$config_log"
      status=0
      FAKE_CURL_ARGV="$argv_log" \
      FAKE_CURL_CONFIG="$config_log" \
      FAKE_CURL_BODY_FILE="$response_file" \
      FAKE_CURL_EXIT="$exit_code" \
        "$helper" > "$stdout_file" 2> "$stderr_file" || status=$?
    }

    assert_success() {
      [ "$status" -eq 0 ] || fail "$1"
    }

    assert_failure() {
      [ "$status" -ne 0 ] || fail "$1 (expected failure)"
      [ ! -s "$stdout_file" ] || fail "$1 (stdout not empty)"
    }

    assert_no_curl() {
      if [ -s "$argv_log" ] || [ -s "$config_log" ]; then
        fail "curl was invoked when no request was expected"
      fi
    }

    assert_argv() {
      grep -qF -- 'https://chatgpt.com/backend-api/wham/usage' "$argv_log" || fail "curl did not target the fixed usage URL"
      grep -qF -- '-K -' "$argv_log" || fail "curl config not read from stdin"
      local marker
      for marker in "$@"; do
        if grep -qF -- "$marker" "$argv_log"; then
          fail "secret marker in curl argv: $marker"
        fi
      done
    }

    assert_config() {
      local token=$1 account=$2
      grep -Fqx -- "header = \"Authorization: Bearer $token\"" "$config_log" || fail "missing Authorization header"
      grep -Fqx -- "header = \"ChatGPT-Account-Id: $account\"" "$config_log" || fail "missing ChatGPT-Account-Id header"
      grep -Fqx -- 'header = "Accept: application/json"' "$config_log" || fail "missing Accept header"
      grep -Fqx -- 'header = "User-Agent: herdr-codex-usage"' "$config_log" || fail "missing User-Agent header"
    }

    assert_source_not_used() {
      if grep -qF -- "$1" "$config_log"; then
        fail "wrong credential source used: $1"
      fi
    }

    assert_no_leaks() {
      local marker
      for marker in "$@"; do
        if grep -qF -- "$marker" "$stdout_file" "$stderr_file" "$argv_log"; then
          fail "secret marker leaked into output or argv: $marker"
        fi
      done
      if [ -n "$(ls -A "$TMPDIR")" ]; then
        fail "helper left files in TMPDIR"
      fi
    }

    assert_output_json() {
      local expected actual
      expected=$(printf '%s' "$1" | jq -S -c .)
      actual=$(jq -S -c . "$stdout_file") || fail "stdout is not valid JSON"
      [ "$expected" = "$actual" ] || fail "unexpected output: $actual"
    }

    now_s=$(date +%s)
    valid_exp=$((now_s + 3600))
    expired_exp=$((now_s - 3600))
    valid_ms=$((now_s * 1000 + 3600000))
    expired_ms=$((now_s * 1000 - 3600000))
    margin_ms=$((now_s * 1000 + 30000))

    acct_pi='ACCT-PI-MARKER-1111'
    acct_codex='ACCT-CODEX-MARKER-2222'
    acct_openai='ACCT-OPENAI-MARKER-3333'

    pi_claim=$(jq -cn --arg acct "$acct_pi" --argjson exp "$valid_exp" '{"https://api.openai.com/auth":{"chatgpt_account_id":$acct},"exp":$exp}')
    pi_token=$(make_jwt "$pi_claim" 'PI-TOKEN-MARKER')
    codex_claim=$(jq -cn --arg acct "$acct_codex" --argjson exp "$valid_exp" '{"https://api.openai.com/auth":{"chatgpt_account_id":$acct},"exp":$exp}')
    codex_token=$(make_jwt "$codex_claim" 'CODEX-TOKEN-MARKER')
    expired_codex_claim=$(jq -cn --arg acct "$acct_codex" --argjson exp "$expired_exp" '{"https://api.openai.com/auth":{"chatgpt_account_id":$acct},"exp":$exp}')
    expired_codex_token=$(make_jwt "$expired_codex_claim" 'EXPIRED-CODEX-TOKEN-MARKER')
    noexp_codex_token=$(make_jwt '{"sub":"fixture"}' 'NOEXP-CODEX-TOKEN-MARKER')
    openai_claim=$(jq -cn --argjson exp "$valid_exp" '{"exp":$exp}')
    openai_token=$(make_jwt "$openai_claim" 'OPENAI-TOKEN-MARKER')

    resp_plus="$work/resp-plus.json"
    cat > "$resp_plus" <<'JSON'
    {"plan_type":"plus","rate_limit":{"primary_window":{"limit_window_seconds":18000,"used_percent":12,"reset_at":1797549822},"secondary_window":{"limit_window_seconds":604800,"used_percent":3,"reset_at":1798053703}}}
    JSON
    resp_pro="$work/resp-pro.json"
    cat > "$resp_pro" <<'JSON'
    {"plan_type":"pro","rate_limit":{"primary_window":null,"secondary_window":{"limit_window_seconds":604800,"used_percent":41,"reset_at":1798053703}}}
    JSON
    resp_unknown="$work/resp-unknown.json"
    cat > "$resp_unknown" <<'JSON'
    {"rate_limit":{"primary_window":{"limit_window_seconds":3600,"used_percent":50,"reset_at":1},"secondary_window":{"limit_window_seconds":604800,"used_percent":41,"reset_at":1798053703}}}
    JSON
    resp_missing="$work/resp-missing.json"
    cat > "$resp_missing" <<'JSON'
    {"rate_limit":{"primary_window":{"limit_window_seconds":18000,"used_percent":22},"secondary_window":null}}
    JSON
    resp_clamp="$work/resp-clamp.json"
    cat > "$resp_clamp" <<'JSON'
    {"rate_limit":{"primary_window":{"limit_window_seconds":18000,"used_percent":150,"reset_at":100},"secondary_window":{"limit_window_seconds":604800,"used_percent":-5,"reset_at":200}}}
    JSON
    resp_none="$work/resp-none.json"
    cat > "$resp_none" <<'JSON'
    {"rate_limit":{"primary_window":{"limit_window_seconds":3600,"used_percent":50,"reset_at":1},"secondary_window":null}}
    JSON
    resp_invalid="$work/resp-invalid.json"
    printf '%s\n' 'not-json RESPONSE-BODY-MARKER' > "$resp_invalid"

    # Pi openai-codex wins over Codex CLI, maps both windows, and keeps secrets out of argv,
    # stdout, stderr, and TMPDIR without modifying auth files.
    reset_auth
    set_pi_codex "$pi_token" "$valid_ms" "$acct_pi"
    set_codex_cli "$codex_token" "$acct_codex"
    before=$(auth_snapshot)
    run_helper "$resp_plus"
    after=$(auth_snapshot)
    assert_success "Pi openai-codex plus payload"
    [ "$before" = "$after" ] || fail "helper changed an auth file"
    assert_argv 'PI-TOKEN-MARKER' 'CODEX-TOKEN-MARKER' "$acct_pi" "$acct_codex"
    assert_config "$pi_token" "$acct_pi"
    assert_source_not_used 'CODEX-TOKEN-MARKER'
    assert_no_leaks 'PI-TOKEN-MARKER' 'CODEX-TOKEN-MARKER' "$acct_pi" "$acct_codex"
    assert_output_json "$(jq -cn --arg scope "$(expect_scope "$acct_pi")" '{scope:$scope,rate_limits:{five_hour:{used_percentage:12,resets_at:1797549822},seven_day:{used_percentage:3,resets_at:1798053703}}}')"

    # Pi openai-codex without a stored accountId reads the JWT account claim.
    reset_auth
    set_pi_codex "$pi_token" "$valid_ms"
    run_helper "$resp_plus"
    assert_success "Pi openai-codex JWT account claim"
    assert_config "$pi_token" "$acct_pi"
    assert_no_leaks 'PI-TOKEN-MARKER' "$acct_pi"
    assert_output_json "$(jq -cn --arg scope "$(expect_scope "$acct_pi")" '{scope:$scope,rate_limits:{five_hour:{used_percentage:12,resets_at:1797549822},seven_day:{used_percentage:3,resets_at:1798053703}}}')"

    # Pi openai is ignored; Codex CLI supplies the credential, including Pro's weekly-only payload.
    reset_auth
    set_pi_openai "$openai_token" "$valid_ms"
    set_codex_cli "$codex_token" "$acct_codex"
    run_helper "$resp_pro"
    assert_success "Codex CLI fallback with Pro payload"
    assert_config "$codex_token" "$acct_codex"
    assert_source_not_used 'OPENAI-TOKEN-MARKER'
    assert_no_leaks 'CODEX-TOKEN-MARKER' 'OPENAI-TOKEN-MARKER' "$acct_codex"
    assert_output_json "$(jq -cn --arg scope "$(expect_scope "$acct_codex")" '{scope:$scope,rate_limits:{seven_day:{used_percentage:41,resets_at:1798053703}}}')"
    [ "$(expect_scope "$acct_pi")" != "$(expect_scope "$acct_codex")" ] || fail "account fingerprints collide"

    # A Pi openai entry alone is not a usable credential and makes no request.
    reset_auth
    set_pi_openai "$openai_token" "$valid_ms"
    run_helper "$resp_plus"
    assert_failure "Pi openai alone has no usable credential"
    assert_no_curl

    # API-key entries are ignored and make no request.
    reset_auth
    set_codex_api_key 'API-KEY-MARKER-CODEX'
    run_helper "$resp_plus"
    assert_failure "Codex API-key entry is ignored"
    assert_no_curl
    assert_no_leaks 'API-KEY-MARKER-CODEX'

    reset_auth
    jq -cn --arg key 'API-KEY-MARKER-PI' '{"openai-codex":{"type":"api_key","key":$key}}' > "$PI_CODING_AGENT_DIR/auth.json"
    run_helper "$resp_plus"
    assert_failure "Pi openai-codex API-key entry is ignored"
    assert_no_curl
    assert_no_leaks 'API-KEY-MARKER-PI'

    # An expired Pi openai-codex credential stops discovery immediately even with Codex CLI available.
    reset_auth
    set_pi_codex "$pi_token" "$expired_ms" "$acct_pi"
    set_codex_cli "$codex_token" "$acct_codex"
    run_helper "$resp_plus"
    assert_failure "expired Pi openai-codex stops discovery"
    assert_no_curl

    reset_auth
    set_pi_codex "$pi_token" "$margin_ms" "$acct_pi"
    set_codex_cli "$codex_token" "$acct_codex"
    run_helper "$resp_plus"
    assert_failure "Pi openai-codex within the 60s margin stops discovery"
    assert_no_curl

    reset_auth
    jq -cn --arg token "$pi_token" --arg account "$acct_pi" \
      '{"openai-codex":{"type":"oauth","access":$token,"accountId":$account}}' > "$PI_CODING_AGENT_DIR/auth.json"
    set_codex_cli "$codex_token" "$acct_codex"
    run_helper "$resp_plus"
    assert_failure "Pi openai-codex without expires stops discovery"
    assert_no_curl

    # Expired or unreadable Codex CLI tokens fail without a request.
    reset_auth
    set_codex_cli "$expired_codex_token" "$acct_codex"
    run_helper "$resp_plus"
    assert_failure "expired Codex CLI credential"
    assert_no_curl

    reset_auth
    set_codex_cli "$noexp_codex_token" "$acct_codex"
    run_helper "$resp_plus"
    assert_failure "Codex CLI token without exp"
    assert_no_curl

    reset_auth
    set_codex_cli "not-a-jwt-CODEX-TOKEN-MARKER" "$acct_codex"
    run_helper "$resp_plus"
    assert_failure "Codex CLI non-JWT token"
    assert_no_curl
    assert_no_leaks 'CODEX-TOKEN-MARKER'

    # Missing and malformed auth fail with empty stdout and no request.
    reset_auth
    run_helper "$resp_plus"
    assert_failure "missing auth files"
    assert_no_curl

    reset_auth
    printf '%s\n' '{"openai-codex":' > "$PI_CODING_AGENT_DIR/auth.json"
    set_codex_cli "$codex_token" "$acct_codex"
    run_helper "$resp_plus"
    assert_failure "malformed Pi auth file"
    assert_no_curl

    reset_auth
    printf '%s\n' '{"auth_mode":' > "$CODEX_HOME/auth.json"
    run_helper "$resp_plus"
    assert_failure "malformed Codex CLI auth file"
    assert_no_curl

    reset_auth
    jq -cn --argjson expires "$valid_ms" '{ "openai-codex": { "type": "oauth", "expires": $expires } }' > "$PI_CODING_AGENT_DIR/auth.json"
    run_helper "$resp_plus"
    assert_failure "Pi openai-codex without access"
    assert_no_curl

    reset_auth
    jq -cn '{ "auth_mode": "chatgpt", "tokens": {} }' > "$CODEX_HOME/auth.json"
    run_helper "$resp_plus"
    assert_failure "Codex CLI without access_token"
    assert_no_curl

    # A partially written auth file is retried once and then succeeds.
    reset_auth
    printf '%s\n' '{"openai-codex":' > "$PI_CODING_AGENT_DIR/auth.json"
    (
      sleep 0.1
      jq -cn --arg token "$pi_token" --argjson expires "$valid_ms" --arg account "$acct_pi" \
        '{"openai-codex":{"type":"oauth","access":$token,"expires":$expires,"accountId":$account}}' \
        > "$PI_CODING_AGENT_DIR/auth.json.tmp"
      mv "$PI_CODING_AGENT_DIR/auth.json.tmp" "$PI_CODING_AGENT_DIR/auth.json"
    ) &
    writer_pid=$!
    run_helper "$resp_plus"
    wait "$writer_pid"
    assert_success "partially written auth file is retried"
    assert_config "$pi_token" "$acct_pi"
    assert_no_leaks 'PI-TOKEN-MARKER' "$acct_pi"
    assert_output_json "$(jq -cn --arg scope "$(expect_scope "$acct_pi")" '{scope:$scope,rate_limits:{five_hour:{used_percentage:12,resets_at:1797549822},seven_day:{used_percentage:3,resets_at:1798053703}}}')"

    # Fallback to the JWT account claim when Codex CLI stores no account_id.
    reset_auth
    set_codex_cli_claim_only "$codex_token"
    run_helper "$resp_plus"
    assert_success "Codex CLI JWT account claim"
    assert_config "$codex_token" "$acct_codex"
    assert_no_leaks 'CODEX-TOKEN-MARKER' "$acct_codex"
    assert_output_json "$(jq -cn --arg scope "$(expect_scope "$acct_codex")" '{scope:$scope,rate_limits:{five_hour:{used_percentage:12,resets_at:1797549822},seven_day:{used_percentage:3,resets_at:1798053703}}}')"

    # Normalization: unknown windows are skipped, missing windows are omitted, percentages clamp,
    # and empty or invalid responses fail with empty stdout and no body/token leakage.
    reset_auth
    set_codex_cli "$codex_token" "$acct_codex"
    run_helper "$resp_unknown"
    assert_success "unknown window skipped"
    assert_output_json "$(jq -cn --arg scope "$(expect_scope "$acct_codex")" '{scope:$scope,rate_limits:{seven_day:{used_percentage:41,resets_at:1798053703}}}')"

    run_helper "$resp_missing"
    assert_success "missing window omitted with default reset"
    assert_output_json "$(jq -cn --arg scope "$(expect_scope "$acct_codex")" '{scope:$scope,rate_limits:{five_hour:{used_percentage:22,resets_at:0}}}')"

    run_helper "$resp_clamp"
    assert_success "used percentages clamped"
    assert_output_json "$(jq -cn --arg scope "$(expect_scope "$acct_codex")" '{scope:$scope,rate_limits:{five_hour:{used_percentage:100,resets_at:100},seven_day:{used_percentage:0,resets_at:200}}}')"

    run_helper "$resp_none"
    assert_failure "no usable windows"
    assert_no_leaks 'CODEX-TOKEN-MARKER' "$acct_codex"

    run_helper "$resp_invalid"
    assert_failure "invalid response JSON"
    assert_no_leaks 'RESPONSE-BODY-MARKER' 'CODEX-TOKEN-MARKER' "$acct_codex"

    run_helper "$resp_plus" 22
    assert_failure "failed curl request"
    assert_no_leaks 'RESPONSE-BODY-MARKER' 'CODEX-TOKEN-MARKER' "$acct_codex"

    touch "$out"
  ''
