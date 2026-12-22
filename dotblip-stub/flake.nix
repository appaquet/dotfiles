# Stubbed version of the dotblip repo.
# `STUB_PRIVATE=1 ./x check` swaps it in.
{
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable"; # the root flake makes this follow its own

  outputs = _: {
    nixosModules.default =
      { lib, ... }:
      {
        options.dotblip = lib.mkOption {
          type = lib.types.attrsOf lib.types.anything;
          default = { };
        };
      };
  };
}
