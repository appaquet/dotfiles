{ pkgs, ... }:
{
  # Rodeo has its own config, ~/.config/rodeo/config.toml, in the Herdr TUI
  # 0.9.5 schema. On first start, with no such file, it copies
  # ~/.config/herdr/config.toml once if one exists, so an unmanaged file
  # inherits whatever prefix and settings that copy happened to carry.
  # Rendering the file here makes every host start from the same config,
  # with ctrl+a as the prefix.
  xdg.configFile."rodeo/config.toml".text = ''
    # Managed by home-manager (home-manager/modules/hc/rodeo.nix). Edit the
    # nix source, not this file: it is a read-only store symlink, so rodeo's
    # settings overlay cannot rewrite it.

    [theme]
    name = "catppuccin"
    dark_name = "catppuccin"
    light_name = "catppuccin-latte"

    [terminal]
    default_shell = "fish"

    [keys]
    prefix = "ctrl+a"
    next_agent = "ctrl+'"
    previous_agent = "ctrl+;"

    [[keys.command]]
    key = "prefix+t"
    command = "${pkgs.btop}/bin/btop"
    description = "Open btop system monitor"
    type = "popup"
    width = "90%"
    height = "90%"

    [ui]
    sidebar_width = 30
    sidebar_min_width = 22
    sidebar_max_width = 44
    mobile_width_threshold = 100
    window_title = "{hostname}: {workspace}"

    [ui.toast]
    delivery = "terminal"
  '';
}
