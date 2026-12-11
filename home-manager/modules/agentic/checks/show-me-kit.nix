{ pkgs }:

# Type check and unit tests of show-me's browser modules, includes, server and shared code.
# The type check runs each tsconfig project (browser, browser tests, server)
# against the locked npm dependencies. The browser suites import their modules
# directly, so they need neither a browser nor the bundle. The server tests build
# jj fixture repositories, so jj and the jj-utils commands are on PATH.
let
  inherit (pkgs) lib;

  bundle = import ../tools/show-me/build.nix { inherit pkgs; };

  src = lib.fileset.toSource {
    root = ../tools/show-me;
    fileset = lib.fileset.unions [
      ../tools/show-me/web
      ../tools/show-me/includes
      ../tools/show-me/cli
      ../tools/show-me/server
      ../tools/show-me/shared
      (lib.fileset.fileFilter (
        file: lib.hasPrefix "tsconfig" file.name && file.hasExt "json"
      ) ../tools/show-me)
    ];
  };
in
pkgs.runCommand "show-me-kit-check"
  {
    nativeBuildInputs = [
      pkgs.bun
      pkgs.jujutsu
      pkgs.typescript
      (import ../../git/jj-utils.nix { inherit pkgs; })
    ];
  }
  ''
    set -eu
    cp -r ${src} suite
    chmod -R u+w suite
    cd suite
    ln -s ${bundle.nodeModules}/node_modules node_modules

    for project in tsconfig.web.json tsconfig.web-test.json tsconfig.server.json; do
      if ! tsc -p "$project" >typecheck.out 2>&1; then
        echo "Type check failed for $project" >&2
        cat typecheck.out >&2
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
