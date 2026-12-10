---
name: herdr-update-check
description: Check what a herdr-app release changed in its shipped layouts, mods and keymap that AP's own clones miss, and port it. Use when a home build warns that herdr-app differs from the verified version, after a llm-agents bump that changes herdr-app, or when AP asks whether the Herdr setup drifted
---

# Herdr update check

Goal: after a herdr-app version change, report how AP's own Herdr clones drifted from the shipped
layouts, mods and keymap, then port what AP approves and mark the setup verified for the new version.

## State

* Load the `herdr-app` skill first: its "AP's setup" notes own where files live, how they link into
  `~/dotfiles`, and the composition-first rule
* Work from the jj workspace root you are in (`jj ls` names it); `just` and `./x` resolve the flake from
  their own directory, so never mix workspaces
* `home-manager/modules/hc/shipped.nix`: `version` (last verified herdr-app) and the reserved shipped names
* `just herdr-drift [version]`: per clone, its base `name@version` and the upstream lines changed since; mods
  AP's layouts use that the shipped `main` layout dropped (a redesign); default keymap changes since
  `version`. Upstream tags live in its cache, `~/.cache/herdr-drift/herdr-app`
* Clones record `cloned_from: {name, version}` in their `mod.json` or layout JSON; upstream never updates them

## Instructions

1. Read upstream `CHANGELOG.md` for the verified→new range (`git -C ~/.cache/herdr-drift/herdr-app show
   v<new>:CHANGELOG.md`), noting look changes and "For layout and mod authors" items
2. Run `just herdr-drift` and report to AP before changing anything: per clone, no change, port, or redesign,
   with the changelog items behind it; keymap additions AP's `dotfiles.herdr-app.keys` lacks; failures of
   `just test herdr-shipped-names`. Wait for AP's go
3. Port what AP approves:
   * Port: apply `git diff v<base> v<new> -- defaults/<kind>/<name>` to the clone by hand, keeping AP's
     changes, then set `cloned_from.version` to the new version
   * Redesign: re-base onto the successor the shipped `main` now uses. Compose the shipped mods in the layout
     and keep AP's features in own mods; clone only what composition cannot cover
   * Reserved names: make `shipped.nix` match the new `defaults/{mods,layouts,themes}`
   * Bump `shipped.version` last, once every clone and the keymap were checked
4. Validate: `herdr-app check` on each changed mod folder (it loads the mod without layout, so sizing and
   layout errors only show in the running window), `just test`, `./x home build`. Then ask AP to land the
   change in `~/dotfiles`, switch there and restart Herdr; confirm with `herdr-app status` and
   `herdr-app shot`. Never run the switch or restart Herdr yourself
   * Tell AP to reopen Herdr from `~/Applications/Home Manager Apps/Herdr.app` and re-pin it in the Dock: a
     Dock icon pinned to an old `/nix/store/...-herdr-app-<old>` bundle relaunches the old version, and
     layouts using new shipped mods then fail with missing mods
   * Before checking the window, confirm the running app is the new version: `jq -r .last_run
     ~/.config/herdr-app/update-notes.json` (written by the app on start) must print `<new>`
5. Re-run `just herdr-drift`: every clone at the new version with no upstream change, and no redesign left
