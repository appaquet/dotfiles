{ pkgs }:

# Unit tests for the matcher behind the show-me icon, the workspace URL, the space ticket and the top
# bar's helper terminals: a space's terminals are its `herdr.space`-labelled ones, its tab pane
# terminals, and their hc helper children; its helpers are those without a pane. Mods cannot import
# from another mod's folder, so check the popup and sidebar copies against the tested modules.

pkgs.runCommand "show-me-unit-check"
  {
    nativeBuildInputs = [ pkgs.bun ];
  }
  ''
    set -eu
    mkdir -p suite/tab-actions suite/spaces-status
    cp ${../app/ap/mods/tab-actions/show-me.js} suite/tab-actions/show-me.js
    cp ${../app/ap/mods/tab-actions/show-me.test.js} suite/tab-actions/show-me.test.js
    cp ${../app/ap/mods/tab-actions/helpers.js} suite/tab-actions/helpers.js
    cp ${../app/ap/mods/tab-actions/helpers.test.js} suite/tab-actions/helpers.test.js
    cp ${../app/ap/mods/spaces-status/show-me.js} suite/spaces-status/show-me.js
    cp ${../app/ap/mods/spaces-status/show-me.test.js} suite/spaces-status/show-me.test.js
    cmp suite/tab-actions/show-me.js ${../app/ap/mods/space-helpers/show-me.js}
    cmp suite/tab-actions/helpers.js ${../app/ap/mods/space-helpers/helpers.js}
    cmp suite/tab-actions/helpers.js ${../app/ap/mods/spaces-status/helpers.js}
    cd suite

    for f in show-me.js show-me.test.js; do
      if ! cmp "tab-actions/$f" "spaces-status/$f"; then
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
