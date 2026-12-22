# dotfiles

## Building & Testing

`./x` drives host and system lifecycle: it resolves hosts, evaluates/builds/switches/activates
configurations, ships results to remote hosts, and runs store operations (gc, optimize, update).

`just` drives repo-local developer tasks that need no host: tests, formatting, helper clones. A
`just` recipe that mirrors an `x` subcommand is only an alias — the implementation stays in `x`, and
new test or tooling commands belong in `just`.

Checks, tests, and local builds (no host needed):

- `just test` - Build every flake check for this system
- `just test <name>...` - Build only the named checks, e.g. `just test pi-session-query-unit`
- `just test-list` - List the check names `just test` accepts
- `just fmt` - Format tracked and untracked nix files; `just fmt --check` verifies without writing
- `just agent-build` - Build the nixantic instruction package to `./result`

Use `./x` script for building and evaluating nix configurations:

- `./x nixos check` - Eval nixos config for current host
- `./x nixos build` - Build nixos config
- `./x home check` - Eval home-manager config
- `./x home build` - Build home-manager config
- `./x darwin check` - Eval darwin config
- `./x darwin build` - Build darwin config
- `HOST=deskapp ./x nixos check` - Check specific host
- `./x check` - Eval all nixos/home/darwin configs for all hosts. Heavy, only use if you think a change could affect other hosts.
- `STUB_PRIVATE=1 ./x check` - Same, with public stubs instead of the private `secrets` and `dotblip` inputs. When you
  use a new module, `secretsFiles` name or output of these inputs, update `secrets-stub/` or `dotblip-stub/` in the same
  change. Stubs are public: only option names and made-up paths

home-manager, nixos, and darwin are independent activation surfaces: each `./x <home|nixos|darwin> switch`
applies only its own surface. Changes under `home-manager/` (ssh, fish, tool configs, ...) take
effect only via `./x home switch` on that host. Pick the surface by where the change lives; check
the surfaces whose configs include the changed tree.

For quick iteration, use `check` first (fast eval) before `build`.
Always pipe `* build` output to temp file since it can be massive, then read it in part.
To find a missing hash, use build functions instead of trying to eval.

NEVER run switch/activate without my explicit approval

## Agentic Instructions

AP's personal agentic instructions (CLAUDE/AGENTS files, commands, skills, rules) are rendered by
`nixantic` from .nix sources under `home-manager/modules/agentic/instructions/`. `nixantic` is a
separate external repo (`github:appaquet/nixantic`) consumed as a flake input. For where to edit
what, the nixantic change workflow (clone, `path:` override, no-push), and validation: read
`home-manager/modules/agentic/AGENTS.md` before editing.

`./nixantic` clones are workspace-relative: work in the clone of the jj workspace you are in
(`home-manager/modules/agentic/AGENTS.md`, Nixantic section, for the workflow).

## Herdr

Load the `herdr-app` skill before any work on Herdr (`home-manager/modules/hc/`, herdr-app mods, layouts,
themes, keys or settings): it holds where AP's Herdr files live and how they reach the running app.

## Module Layout

For modules that declare options (examples: `home-manager/modules/hc/`, `home-manager/modules/agentic/pi/`):

- Name options `dotfiles.<feature>[.<sub>]`, after the feature file or folder
- A file declaring options holds only the declarations and the wiring that applies them, never AP's values.
  In a feature folder that also holds values, name it `module.nix` (`<sub>-module.nix` for a sub-part, e.g.
  `hc/app-module.nix`); an options-only file or folder keeps its name
- AP's values go in the feature's `default.nix`, which imports the module; split them into more files only
  when large. Host-specific values stay in host files
- Every feature is a folder whose `flake-module.nix` publishes it as `flake.modules.<class>.<feature>` (`homeManager`,
  `nixos`, `darwin`). Hosts and `base` import features by name (`with inputs.self.modules.<class>; [ ... ]`), then
  host-local files by path; importing a feature is what enables it, so plain features get no `enable` flag
- Import option modules from each surface's `base` (`<surface>/modules/base/`), which every host of that surface
  imports, and gate them with `enable`
- A feature that applies to more than one surface lives under `common/<feature>/`: its modules plus one
  `flake-module.nix` registering it for every surface it covers. `common/` is an import-tree root alongside
  `home-manager/`, `nixos/` and `darwin/`
- Inside `common/<feature>/`, name a plain per-surface body after its surface (`common/docker/{home,nixos}.nix`);
  option modules declaring the same option path on several surfaces keep their name in per-surface folders
  (`common/restic/{home,nixos}/backup.nix`); one body valid on every surface stays `default.nix` (`common/cachix/`)

## Nix Conventions

- Format with `just fmt` (nixfmt) before committing
- Eval first (`./x <home|nixos|...> check`), then build — builds are expensive
- Missing hash: build instead of eval (builds surface hash mismatch errors)
- Agent guidance: most nix changes are fine for mid dev. Use senior dev for complex nix structures,
  and staff if blocked
- When updating an overlay / fetchFromGithub dependency, set the rev to target (commit, tag, etc.),
  then set hash to `lib.fakeHash`, then build home/nixos. This will fail with the expected hash that
  you can then use. DON'T manually fetch dependencies to compute its hash.
- `just agent-build` and flake builds of a dirty tree see the jj working copy directly (nix warns "Git tree is dirty"): new files only need a jj snapshot (any jj command) before the build; no `git add` staging is required (nix 2.34)
