# Public stand-in for the private `secrets` input, so configurations evaluate without access to it. `STUB_PRIVATE=1
# ./x check` swaps it in. It holds only option names and fake values: never activate anything built with it.
#
# Update it in the same change that uses a new module from `inputs.secrets` or a new `config.sops.secretsFiles` name.
{
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable"; # the root flake makes this follow its own

  outputs =
    _:
    let
      common =
        { lib, ... }:
        {
          options.sops = {
            secretsFiles = lib.mkOption { type = lib.types.attrsOf lib.types.str; };

            secrets = lib.mkOption {
              default = { };
              type = lib.types.attrsOf (
                lib.types.submodule {
                  freeformType = lib.types.attrsOf lib.types.anything;

                  options.path = lib.mkOption {
                    type = lib.types.str;
                    default = builtins.toFile "fake-secret" "{}"; # exists, and also reads as empty JSON
                  };
                }
              );
            };
          };

          config.sops.secretsFiles = lib.genAttrs [
            "common"
            "home"
            "work"
            "servapp"
            "dotblip"
          ] (name: "/fake-secrets/${name}.yaml");
        };
    in
    {
      homeManager = {
        inherit common;
        dev = { };
        nixAuth = { };
        exomind = { };
      };

      nixos = {
        inherit common;
        servapp = { };
        piapp = { };
        wifi = { };
        vps = { };
      };
    };
}
