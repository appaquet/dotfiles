{ pkgs }:

# Unit tests for the sidebar switching to spaces `jjwh` asked to show (`spaces-status` mod).

pkgs.runCommand "space-show-unit-check"
  {
    nativeBuildInputs = [ pkgs.bun ];
  }
  ''
    set -eu
    mkdir -p suite
    cp ${../app/ap/mods/spaces-status/show.js} suite/show.js
    cp ${../app/ap/mods/spaces-status/show.test.js} suite/show.test.js
    cd suite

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
