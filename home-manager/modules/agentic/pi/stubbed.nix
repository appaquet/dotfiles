{
  inputs,
  inputs',
  instructionModules,
  pkgs,
}:

# Stubbed version of my Pi setup, with secrets repo stubbed.
let
  home = inputs.home-manager.lib.homeManagerConfiguration {
    inherit pkgs;
    extraSpecialArgs = { inherit inputs'; };

    modules = [
      inputs.secrets.homeManager.common
      inputs.nixantic.homeManagerModules.default
      ../nixantic.nix
      ../tools
      ../../nono
      ./default.nix
      {
        home = {
          username = "pi-stubbed";
          homeDirectory = "/home/pi-stubbed";
          stateVersion = "24.11";
          enableNixpkgsReleaseCheck = false;
        };
      }
    ]
    ++ instructionModules;
  };
in
pkgs.writeShellApplication {
  name = "pi-stubbed";
  text = ''
    export PI_CODING_AGENT_DIR="''${PI_CODING_AGENT_DIR:-$HOME/.local/state/pi-stubbed}"
    export PATH="${home.config.home.path}/bin:$PATH"

    mkdir -p "$PI_CODING_AGENT_DIR"
    cp -r --no-dereference --no-preserve=mode --remove-destination \
      ${home.config.home-files}/.pi/agent/. "$PI_CODING_AGENT_DIR/"

    exec pi "$@"
  '';
}
