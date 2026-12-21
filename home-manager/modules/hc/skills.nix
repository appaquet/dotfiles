# Agent skills for herdr-core (hc) and herdr-app, rendered by nixantic for every agent harness.
{ inputs', ... }:

{
  nixantic = {
    # The description is AP-owned; the body is the upstream skill's body plus AP's sections, starting
    # with a pointer to the herdr-app skill that holds AP's setup notes.
    sources.harnesses.skills."herdr-core".main =
      { scope }:
      let
        upstream = builtins.readFile "${inputs'.llm-agents.packages.herdr-core.src}/skills/herdr-core/SKILL.md";
        parts = builtins.match "---\nname: [^\n]*\ndescription: ([^\n]*)\n---\n((.|\n)*)" upstream;
      in
      {
        description = "Use herdr-core (its CLI is hc) to talk to or coordinate other agents running in Herdr terminals or on another machine, run servers, watchers and other processes that keep going until stopped, read or control terminals, or work on another machine; also to show or arrange things in the Herdr window or build Herdr mods and layouts. For sub-agent work, use your harness's own sub-agent tooling when available. For those processes, prefer hc over shell '&', nohup or tmux. Also use it to find or set the ticket (Linear, Jira or GitHub issue link) of the Herdr space you work in.";
        content =
          builtins.elemAt parts 1
          + "\nFor mods, layouts and themes in AP's setup, use the installed `herdr-app` skill (it carries AP's setup notes) rather than `herdr-app --skill`.\n"
          + ''

            ## Background jobs

            * Ignore the hc manual's "Slow commands: don't block yourself" section.
            * Start a background process with `hc run --bg --name <name> --cwd <dir> -- <command> ...`. Run the program in the terminal's foreground so Herdr can show its output and manage it.
            * Add `--outlive-parent` when it should continue after the launching terminal exits. `--bg` only returns control to you. Keep session-only processes tied to their parent.
            * Wait for a server to be ready with a bounded `hc wait <t> --output <text>` and use `hc read` for its output. Give AP the name and terminal address when handing it off.
            * Sub-agents share the lead's `$HC_TERMINAL_ID`, so hc notes about a process a sub-agent starts reach the lead, never the sub-agent. As a sub-agent, pass `--no-notify`, wait with a bounded `hc wait`, and report the terminal name to the lead.
            * If `hc` is unavailable or declined, explain the impact on the requested lifetime and visibility before proposing an alternative. Follow stricter task rules, such as ${
              scope.skills."show-me".reference
            } for `show-me-serve`.

            ## Space ticket

            * A Herdr space can carry a ticket: one issue URL (Linear, Jira, GitHub, …) that AP links to the work done in that space. Herdr shows it as an icon on the space.
            * `space-ticket` prints your space's ticket from any terminal of the space, on any machine. Read it when the work needs the ticket, e.g. AP refers to "the ticket". When none is set, ask AP instead of guessing one.
            * Set, replace or clear it only when AP asks: `space-ticket set <url>` or `space-ticket clear`. It updates the whole space, and Herdr shows the change.
          '';
      };

    # The herdr-app source ships its skill without frontmatter, so the body is wrapped here.
    sources.harnesses.skills."herdr-app".main = {
      description = "Control the Herdr window with herdr-app (show, arrange or focus spaces, tabs and panes), and AP's Herdr setup. Load it before any work on Herdr mods, layouts, themes, keys or settings (`home-manager/modules/hc/`, `~/.config/herdr-app`) and on herdr-app version bumps. Use herdr-core (hc), not herdr-app, to start, read, message or clean up agents and programs.";
      content = builtins.readFile "${inputs'.llm-agents.packages.herdr-app.src}/src/SKILL.md" + ''

        ## AP's setup

        * Own mods, layouts and themes live in `home-manager/modules/hc/app/<package>/{mods,layouts,themes}/` (dotfiles repo). Edit and create them there
        * `~/.config/herdr-app` holds links only. Own mods, layouts and themes link through the store into `~/dotfiles` (the default jj checkout) and are writable: a jj workspace's edits are live only once they land in `~/dotfiles`. A new package or mod needs a home switch from there: ask AP to land and run it
        * Move `mod.clone` and `layout.clone` output into a package; do not leave it under `~/.config/herdr-app`
        * Links that end in `/nix/store` (e.g. Catppuccin themes) are pinned third-party content: read-only. Clone to customize
        * Compose before cloning: a layout can show shipped mods by name, and those update with the app, while clones never do. Keep AP's features in small own mods next to shipped ones; clone only what composition cannot cover, and keep its `cloned_from`
        * Mods never call `layout.set`: it writes saved clicks into the repo layout file
        * After a herdr-app version change, run the `herdr-update-check` skill
        * Shipped names are reserved; the build rejects them
        * Editing a linked mod does not hot-reload: run `touch -h ~/.config/herdr-app/mods/<name>`
        * `herdr-app check` works on a linked folder
      '';
    };
  };
}
