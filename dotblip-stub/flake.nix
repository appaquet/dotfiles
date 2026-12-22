# Public stand-in for the private `dotblip` input, so NixOS configurations evaluate without access to it.
# `STUB_PRIVATE=1 ./x check` swaps it in. The `dotblip` options are accepted and ignored.
#
# Update it in the same change that uses a new output of `inputs.dotblip`.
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
