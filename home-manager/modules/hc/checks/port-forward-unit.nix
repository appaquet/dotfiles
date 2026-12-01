{ pkgs }:

# Unit tests for port forwards: port-list parsing and validation, the forward terminal's hc command,
# and the start/stop decisions behind the sidebar's forward terminals. Both mods carry the same module
# (a mod cannot import from another mod's folder), so the suite runs both copies and fails when they
# drift apart.

pkgs.runCommand "port-forward-unit-check"
  {
    nativeBuildInputs = [ pkgs.bun ];
  }
  ''
    set -eu
    mkdir -p suite/spaces-status suite/port-forward
    cp ${../app/ap/mods/spaces-status/forwards.js} suite/spaces-status/forwards.js
    cp ${../app/ap/mods/spaces-status/forwards.test.js} suite/spaces-status/forwards.test.js
    cp ${../app/ap/mods/port-forward/forwards.js} suite/port-forward/forwards.js
    cp ${../app/ap/mods/port-forward/forwards.test.js} suite/port-forward/forwards.test.js
    cd suite

    for f in forwards.js forwards.test.js; do
      if ! cmp "spaces-status/$f" "port-forward/$f"; then
        echo "The two copies of $f differ; keep them byte-identical" >&2
        exit 1
      fi
    done

    if ! HOME=$TMPDIR bun test >unit.out 2>&1; then
      cat unit.out >&2
      exit 1
    fi

    if ! grep -E "^[[:space:]]+[1-9][0-9]* pass$" unit.out >/dev/null; then
      echo "The suite reported no passing tests" >&2
      cat unit.out >&2
      exit 1
    fi

    if ! grep -E "^[[:space:]]+0 fail$" unit.out >/dev/null; then
      echo "The suite reported failures" >&2
      cat unit.out >&2
      exit 1
    fi

    touch "$out"
  ''
