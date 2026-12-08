{ pkgs }:

# Unit tests for space tickets: the ticket dialog's URL check (`ticket` mod) and the sidebar's
# forgetting of closed spaces' tickets (`spaces-status` mod). Each mod owns its own module.

pkgs.runCommand "tickets-unit-check"
  {
    nativeBuildInputs = [ pkgs.bun ];
  }
  ''
    set -eu
    mkdir -p suite/ticket suite/spaces-status
    cp ${../app/ap/mods/ticket/tickets.js} suite/ticket/tickets.js
    cp ${../app/ap/mods/ticket/tickets.test.js} suite/ticket/tickets.test.js
    cp ${../app/ap/mods/spaces-status/tickets.js} suite/spaces-status/tickets.js
    cp ${../app/ap/mods/spaces-status/tickets.test.js} suite/spaces-status/tickets.test.js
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
