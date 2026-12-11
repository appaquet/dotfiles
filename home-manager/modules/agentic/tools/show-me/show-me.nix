{ pkgs }:

let
  # The fileset holds the command, the store it uses and the shared code, without
  # tests so editing them does not rebuild the wrapper. It must grow when the
  # command imports another folder.
  src = pkgs.lib.fileset.toSource {
    root = ./.;
    fileset = pkgs.lib.fileset.difference (pkgs.lib.fileset.unions [
      ./cli
      ./server
      ./shared
    ]) (pkgs.lib.fileset.fileFilter (file: pkgs.lib.hasSuffix ".test.ts" file.name) ./.);
  };
in
pkgs.writeShellApplication {
  name = "show-me";

  runtimeInputs = [ pkgs.bun ];

  text = ''
    exec bun ${src}/cli/show-me.ts "$@"
  '';
}
