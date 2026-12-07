{ inputs, ... }:

{
  imports = [
    inputs.secrets.homeManager.exomind
  ]
  ++ (with inputs.self.modules.homeManager; [
    base
    agentic
    dev
    docker
    media
    vms
    vpn
    work
  ]);

  dotfiles.nono.profiles.machine.filesystem.allow = [
    "$HOME/Projects"
    "$HOME/Work"
    "$HOME/.cache/dotcore"
  ];
  programs.direnv.config = {
    whitelist = {
      prefix = [
        "/home/appaquet/work/dotcore/dotcore"
        "/home/appaquet/work/bluecap/relay-app"
      ];
    };
  };

  dotfiles.hc.space-url.vars = [
    "DOTCORE_PUBLIC_ORIGIN"
    "PUBLIC_URL" # relay
    "APP_URL" # vlx
  ];

  home.username = "appaquet";
  home.homeDirectory = "/home/appaquet";
  home.stateVersion = "23.11";
}
