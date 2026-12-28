{
  config,
  inputs',
  lib,
  pkgs,
  ...
}:

let
  instructions = config.nixantic.instructions.rendered;
in
{
  imports = [
    ./module.nix
    ./models.nix
    ./plugins
  ];

  dotfiles.pi = {
    enable = true;
    package = inputs'.llm-agents.packages.pi.override { useBun = false; };
    authFile = config.sops.secrets.pi_auth_json.path;
    environment = {
      JJ_EDITOR.value = "false"; # fail loud if a jj command tries to open an editor

      # macOS writes the system clipboard directly. A Linux session with a display set expects
      # xclip/xsel and never falls back to OSC 52, so this makes Pi always emit OSC 52 and copies
      # reach the terminal's clipboard (herdr-app).
      PI_CLIPBOARD_OSC52 = lib.mkIf pkgs.stdenv.hostPlatform.isLinux { value = "1"; };
    };

    settings = {
      # The MCP extension activates codemode only after hashline has registered its tools, which makes
      # hashline's rules change after the first message. On providers that can't take prompt updates
      # mid-conversation, that loses the prompt cache and earlier thinking.
      defaultTools = [ "+codemode" ];
      doubleEscapeAction = "tree";
      hideThinkingBlock = false;
      notices = {
        cacheMisses = true;
        cacheWarming = true;
        compactionCosts = true;
        reasoningDrops = true;
      };
      quietStartup = "header";
      tuiMode = "fullscreen";
    };
  };

  home.file.".pi/agent/mcp.json".text = builtins.toJSON {
    mcpServers.chrome = {
      command = "mcp-npx";
      args = [
        "-y"
        "chrome-devtools-mcp@latest"
        "--browser-url=http://127.0.0.1:9222"
      ];
      exposure = "codemode";
    };
    mcpServers."chrome-headless" = {
      command = "mcp-chrome-headless";
      args = [ ];
      exposure = "codemode";
    };
  };

  home.file.".pi/agent/AGENTS.md".source = "${instructions.package}/pi/AGENTS.md";
  home.file.".pi/agent/prompts".source = "${instructions.package}/pi/prompts";
  home.file.".pi/agent/skills".source = "${instructions.package}/pi/skills";
  home.file.".pi/agent/agents".source = "${instructions.package}/pi/agents";

  # pi secrets
  sops.secrets.pi_exa_api_key.sopsFile = config.sops.secretsFiles.work;
  sops.secrets.pi_exa_api_key.key = "pi/exa_api_key";
  sops.secrets.pi_auth_json.sopsFile = config.sops.secretsFiles.work;
  sops.secrets.pi_auth_json.key = "pi/auth_json";

  dotfiles.nono.profiles.pi = {
    meta.version = "1.0.0";

    extends = "coding-agent";

    filesystem.allow = [
      "$HOME/.pi"
      "$HOME/.local/share/pi"
      "$HOME/.config/pi-hashline-edit-pro"
    ]
    ++ lib.optionals pkgs.stdenv.hostPlatform.isDarwin [
      "$HOME/Library/Application Support/chrome-devtools-mcp"
    ]
    ++ lib.optionals pkgs.stdenv.hostPlatform.isLinux [ "$HOME/.local/share/chrome-devtools-mcp" ];

    filesystem.read_file = [
      "$HOME/.config/sops-nix/secrets/pi_exa_api_key"
      "$HOME/.config/sops-nix/secrets/pi_auth_json"
    ];

    # pi-x-ide does a sig 0 on ide processes, which is blocked unfortunately...
    # i'd rather have that leak than have the ide not work
    security.signal_mode = "allow_all";

    network.block = false;
  };
}
