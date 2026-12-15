{
  pkgs,
  lib,
  inputs,
  ...
}:

{
  imports = [
    inputs.secrets.homeManager.common
    inputs.nix-index-database.homeModules.default
    inputs.nixantic.homeManagerModules.default
  ]
  # Features published as flake.modules.homeManager.<name>
  ++ (with inputs.self.modules.homeManager; [
    git
    restic
    fish
    tmux
    neovim
    nono
    utils
    ssh
  ])
  ++ [
    ../hc
  ];

  programs.home-manager.enable = true;

  # Home surfaces ride unstable nixpkgs while home-manager is on its release
  # branch, so the version mismatch is intended; suppress the warning.
  home.enableNixpkgsReleaseCheck = false;

  # SSH agent socket persistence for tmux sessions
  dotfiles.ssh-agent.enable = true;

  # https://github.com/nix-community/nix-direnv#via-home-manager
  programs.direnv = {
    enable = true;
    nix-direnv.enable = true;
    enableFishIntegration = true;
    config = {
      whitelist = {
        prefix = [
          "~/dotfiles"
        ];
      };
    };
  };

  # pre-built nix-index (nix-locate <file>, comma (,))
  programs.nix-index-database.comma.enable = true;
  programs.nix-index.enable = true;

  home.packages =
    (with pkgs; [
      manix # nix doc cli searcher
      nix-output-monitor # better nix build output (nom)
      nixfmt
      nvd # nix package diff tool
      nix-tree # explore nix derivations dependencies (https://github.com/utdemir/nix-tree)
      cachix
      nix-diff # diff nix derivations

      tealdeer # rust version of tldr

      killall
      watch
      bc

      bat # cat replacement
      lsd # ls replacement
      hexyl

      fzf
      ripgrep
      fd # replacement for find

      dua
      bottom
      btop
      htop
      stress

      ookla-speedtest
      mtr
      gping
      bandwhich
      dig
      whois
      jq
      jless
      hl-log-viewer

      zip
      unzip
      pigz
      gzip
      bzip2
      gnutar

      curl
      wget
      socat

      rsync
      rclone
    ])
    ++ lib.optionals pkgs.stdenv.hostPlatform.isLinux [
      pkgs.libtree # recursive ldd
      pkgs.dool # dstat alternative, only on linux
      pkgs.wol # wake on lan
      pkgs.iotop
      pkgs.systemctl-tui
    ]
    ++ lib.optionals pkgs.stdenv.hostPlatform.isDarwin [
      pkgs.macpow
    ];
}
