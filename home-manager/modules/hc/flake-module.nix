{
  # The herdr skills join the standalone agent instruction builds, the way hc/default.nix adds them to a home
  # configuration.
  dotfiles.agentic.instructionModules = [ ./skills.nix ];

  perSystem =
    { pkgs, inputs', ... }:
    {
      checks.herdr-shipped-names = import ./checks/herdr-shipped-names.nix {
        inherit pkgs;
        inherit (inputs'.llm-agents.packages) herdr-app;
      };
      checks.herdr-codex-usage-unit = import ./checks/herdr-codex-usage-unit.nix { inherit pkgs; };
      checks.hc-space-url-hook = import ./checks/hc-space-url-hook.nix { inherit pkgs; };
      checks.port-forward-unit = import ./checks/port-forward-unit.nix { inherit pkgs; };
      checks.show-me-unit = import ./checks/show-me-unit.nix { inherit pkgs; };
      checks.space-show-unit = import ./checks/space-show-unit.nix { inherit pkgs; };
      checks.space-ticket-unit = import ./checks/space-ticket-unit.nix { inherit pkgs; };
      checks.spaces-rows-unit = import ./checks/spaces-rows-unit.nix { inherit pkgs; };
      checks.status-bar-color-unit = import ./checks/status-bar-color-unit.nix { inherit pkgs; };
      checks.status-bar-clock-unit = import ./checks/status-bar-clock-unit.nix { inherit pkgs; };
      checks.status-bar-pace-unit = import ./checks/status-bar-pace-unit.nix { inherit pkgs; };
      checks.status-bar-sources-unit = import ./checks/status-bar-sources-unit.nix { inherit pkgs; };
      checks.tickets-unit = import ./checks/tickets-unit.nix { inherit pkgs; };
    };
}
