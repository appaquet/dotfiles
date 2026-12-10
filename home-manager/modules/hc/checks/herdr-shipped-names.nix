{ pkgs, herdr-app }:

# The reserved names in `shipped.nix` must match what the pinned herdr-app ships: a shipped name missing
# from the lists would let an own mod, layout or theme take it and be overwritten by the app on start.
let
  shipped = import ../shipped.nix;
  expected = pkgs.writeText "herdr-shipped-names" (
    pkgs.lib.concatMapStrings (kind: "${kind} ${pkgs.lib.concatStringsSep " " shipped.${kind}}\n") [
      "mods"
      "layouts"
      "themes"
    ]
  );
in
pkgs.runCommand "herdr-shipped-names-check" { } ''
  set -eu
  defaults=${herdr-app.src}/defaults
  names() {
    find "$defaults/$1" -mindepth 1 -maxdepth 1 "''${@:2}" -exec basename {} \; | sed 's/\.json$//' | sort | tr '\n' ' ' | sed 's/ $//'
  }
  {
    echo "mods $(names mods -type d)"
    echo "layouts $(names layouts -name '*.json')"
    echo "themes $(names themes -name '*.json')"
  } >actual

  if ! diff -u ${expected} actual; then
    echo "home-manager/modules/hc/shipped.nix does not match herdr-app ${herdr-app.version} (- listed, + shipped)." >&2
    echo "Refresh it with the herdr-update-check skill." >&2
    exit 1
  fi
  touch "$out"
''
