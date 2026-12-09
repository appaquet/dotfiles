{ pkgs }:

# Behavioral tests for `space-ticket`, the agents' command for their Herdr space's ticket. A stub
# `hc` serves `ls`, `get` and `label` from a JSON state file, so each case checks the labels the
# command leaves on every terminal, not just its output.
let
  spaceTicket = import ../space-ticket.nix { inherit pkgs; };
in
pkgs.runCommand "space-ticket-unit-check"
  {
    nativeBuildInputs = [
      pkgs.jq
      spaceTicket
    ];
  }
  ''
    set -eu
    mkdir bin
    cat >bin/hc <<'EOF'
    #!${pkgs.bash}/bin/bash
    # hc stub: `ls --json [--label k=v]`, `get --json <t>`, `label <t> k=v` over $HC_STATE.
    set -eu
    cmd=$1; shift
    case $cmd in
    ls)
      filter='.'
      if [ "''${2:-}" = --label ]; then
        k=''${3%%=*} v=''${3#*=}
        filter="select(.labels[\"$k\"] == \"$v\")"
      fi
      jq "{terminals: [.terminals[] | $filter | del(.labels)]}" "$HC_STATE"
      ;;
    get)
      jq -e --arg a "$2" '.terminals[] | select(.address == $a)' "$HC_STATE" || { echo '{"error":"no terminal"}'; exit 1; }
      ;;
    label)
      k=''${2%%=*} v=''${2#*=}
      jq -e --arg a "$1" '.terminals[] | select(.address == $a)' "$HC_STATE" >/dev/null || exit 1
      jq --arg a "$1" --arg k "$k" --arg v "$v" \
        '.terminals |= map(if .address == $a then (if $v == "" then del(.labels[$k]) else .labels[$k] = $v end) else . end)' \
        "$HC_STATE" >"$HC_STATE.new"
      mv "$HC_STATE.new" "$HC_STATE"
      ;;
    esac
    EOF
    chmod +x bin/hc
    export PATH="$PWD/bin:$PATH"
    export HC_STATE="$PWD/state.json"

    # Space A: tab t1 with helper child t2 (no label) and grandchild t3; t4 is a child of t1 that opted
    # into space B; t5 is space B's tab.
    reset() {
      cat >"$HC_STATE" <<'EOF'
    {"terminals": [
      {"address": "t1", "parent": null, "labels": {"herdr.space": "spA"}},
      {"address": "t2", "parent": "t1", "labels": {}},
      {"address": "t3", "parent": "t2", "labels": {}},
      {"address": "t4", "parent": "t1", "labels": {"herdr.space": "spB"}},
      {"address": "t5", "parent": null, "labels": {"herdr.space": "spB", "space.ticket": "https://jira.acme.com/browse/OPS-9"}}
    ]}
    EOF
    }

    fail() {
      echo "FAIL: $1" >&2
      cat "$HC_STATE" >&2
      exit 1
    }

    # Space-ticket labels of every terminal, as `t1=<url> t2= …`.
    tickets() {
      jq -r '[.terminals[] | "\(.address)=\(.labels["space.ticket"] // "")"] | join(" ")' "$HC_STATE"
    }

    reset
    HC_TERMINAL_ID=t3 space-ticket set ' https://linear.app/acme/issue/ENG-1 ' >out || fail "set from a grandchild"
    [ "$(tickets)" = "t1=https://linear.app/acme/issue/ENG-1 t2=https://linear.app/acme/issue/ENG-1 t3=https://linear.app/acme/issue/ENG-1 t4= t5=https://jira.acme.com/browse/OPS-9" ] \
      || fail "set labels the whole space and nothing else: $(tickets)"

    [ "$(HC_TERMINAL_ID=t2 space-ticket)" = "https://linear.app/acme/issue/ENG-1" ] || fail "get from a child"
    [ "$(HC_TERMINAL_ID=t4 space-ticket get)" = "https://jira.acme.com/browse/OPS-9" ] || fail "a child of another space reads its own space"

    HC_TERMINAL_ID=t1 space-ticket clear >out || fail "clear"
    [ "$(tickets)" = "t1= t2= t3= t4= t5=https://jira.acme.com/browse/OPS-9" ] || fail "clear removes only this space's labels: $(tickets)"

    if HC_TERMINAL_ID=t1 space-ticket get >out 2>err; then fail "get without a ticket succeeds"; fi
    grep -q "no ticket set for this space" err || fail "get without a ticket says so: $(cat err)"

    reset
    if HC_TERMINAL_ID=t1 space-ticket set 'ftp://x/y' 2>err; then fail "non-http URL accepted"; fi
    grep -q "not an http(s) URL" err || fail "rejection says why: $(cat err)"
    if HC_TERMINAL_ID=t1 space-ticket set 'ENG-1' 2>err; then fail "bare ticket id accepted"; fi
    [ "$(tickets)" = "t1= t2= t3= t4= t5=https://jira.acme.com/browse/OPS-9" ] || fail "rejected set changes nothing: $(tickets)"

    if env -u HC_TERMINAL_ID space-ticket 2>err; then fail "runs outside Herdr"; fi
    grep -q "not in a Herdr terminal" err || fail "outside Herdr says so: $(cat err)"

    if HC_TERMINAL_ID=t9 space-ticket 2>err; then fail "runs for an unknown terminal"; fi
    grep -q "belongs to no Herdr space" err || fail "unknown terminal says so: $(cat err)"

    if HC_TERMINAL_ID=t1 space-ticket set 2>err; then fail "set without a URL"; fi
    grep -q "usage:" err || fail "usage error prints usage"

    touch "$out"
  ''
