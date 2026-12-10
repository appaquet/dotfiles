# What herdr-app ships at `version`: the mod, layout and theme names it installs and rewrites on start.
# `version` is the herdr-app release AP's setup was last verified against (these names, the clones'
# `cloned_from`, and the pinned keymap). A home build warns when the installed herdr-app differs, and the
# `herdr-shipped-names` check compares these names with the pinned source. Refresh with the
# `herdr-update-check` skill.
{
  version = "0.1.20";

  mods = [
    "agents"
    "changes"
    "confirm"
    "files"
    "help"
    "machine-add"
    "menu"
    "new-menu"
    "pane"
    "peek"
    "picker"
    "prompt"
    "sheet-pane"
    "sheet-side"
    "sheet-tabs"
    "spaces"
    "tabs"
    "terminals-bar"
    "terminals-pane"
    "toast"
    "win98"
    "workspace-chrome"
    "workspace-status"
    "worktree"
  ];

  layouts = [
    "main"
    "terminals"
    "win98"
  ];

  themes = [
    "atom-one-dark"
    "win98"
  ];
}
