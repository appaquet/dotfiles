# Agentic Personal Layer

This tree owns all production instruction sources, acceptance checks, and AP runtime glue.

## Boundary

- Production instructions live under `instructions/`: .nix fragments rendered by nixantic into harness artifacts (CLAUDE/AGENTS files, commands, skills, rules).
- Production acceptance checks live under `checks/`.
- Runtime glue lives under `claude/`, `opencode/`, `pi/`, and the module files in this tree.
- Generic renderer, module, and check changes belong in the external `nixantic` repo (see Nixantic).

## Where To Look

- For production instruction or acceptance changes, edit the source .nix files under `instructions/` and `checks/` — never the rendered artifacts (e.g. `~/.claude/commands/`, `~/.config/opencode/prompts/`, rendered CLAUDE/AGENTS files).
- For generic framework changes, work in a clone of the `nixantic` repo (see Nixantic) and read its `CLAUDE.md` first.
- For Home Manager wiring, read `default.nix` and `nixantic.nix`.

## Nixantic

`nixantic` (`github:appaquet/nixantic`) is a separate external repo, consumed as a flake input. The dotfiles `flake.nix` has a commented local `path:` override.

To change nixantic:
1. Run `just nixantic-clone` from the jj workspace you are working in (or from the dotfiles root if you are not in one): it creates the gitignored `./nixantic` clone in that checkout (jj git colocate, `main` tracking `main@origin`), or fetches the latest if the clone already exists. Don't use an https remote, but git+ssh. Make the changes there, as separate commits in that clone, alongside the dotfiles change.
2. Switch the dotfiles nixantic input to the `path:` override pointing at this workspace's `./nixantic` dir, so dotfiles acts on the unpushed local changes.
3. Never push to the nixantic repo: when a push is required, tell the user and let the user push. After the push, the user removes the `path:` override and updates the input back to `github:appaquet/nixantic` (`nix flake update nixantic`).

`./nixantic` is gitignored and workspace-relative: the dotfiles root and each jj workspace may each hold a separate clone, maintained independently by `just nixantic-clone`. Work in the clone of the jj workspace you are in (create it if missing); do not reach for a clone in another checkout. If a project doc names a canonical checkout for the current work, that one wins.

Validate the standalone framework with `nix flake check --show-trace` inside a nixantic clone.

## Editing Production Instructions

Before editing anything under `instructions/`, load and follow the `mem-writing` skill.

Nixantic sources compose prompt text at build time. They do not define runtime workflow or control flow.

- Framework fields affect rendering; extra block attributes are text fragments until interpolated.
- Point at rules with real references, not prose names: when instruction text refers to a skill, command, or block, interpolate its reference (e.g. `scope.skills."version-control".reference`) so the model gets a concrete pointer instead of a vague rule name.
- Main instructions become persistent context.
- Commands become complete prompts when invoked.
- Commands always declare an argument (`arguments = [ { label = "..."; } ]`): nixantic renders the `<label>: $ARGUMENTS` line only from a declaration, and a pi prompt without `$ARGUMENTS` drops text passed at invocation (Claude and OpenCode append it). The corpus check enforces the placeholder.
- Source position controls text placement, not execution timing.
- The model sees rendered text, not Nix attributes, block provenance, or AP's external workflow.

Before planning an instruction change:

1. Review the full branch diff.
2. Render the affected artifacts.
3. Inspect the complete model-visible context.
4. Describe the behavioral change without Nix terminology.
5. Remove every file change that has no model-visible effect.

## Notes

Generated outputs under `result/` and downstream configuration trees are never edited. Change the
source `.nix` files and regenerate them with the validation commands.

## Show-me Development

Code lives in `tools/show-me/` (relative to this folder): `server/` (Bun server), `web/` (reader app), `includes/` (`diagrams-auto` and `feedback-auto` scripts for artifacts), `build.nix` (bundle build), `fixtures/reader/` (parity fixture root). It is TypeScript bundled with `bun build`; the browser has no CDN dependency.

* Develop: `just show-me-dev [root] [port]` from the dev shell serves `root` from the working tree, rebuilding the bundle on change. Check the reader against `fixtures/reader/` in a browser.
* Dependencies: run `npm install --save-exact <pkg>`, `npm uninstall <pkg>` and `npm ci` in `tools/show-me/`, never `bun install`. `package-lock.json` feeds the nix build; there is no hash to update. After any dependency change, run `npm audit` and `npm outdated` and report every finding to AP; never just note one in a document. Keep `@types/bun` at the nixpkgs Bun version.
* Checks: `just test agentic-show-me-kit agentic-show-me-serve` runs the type check and Bun tests. Locally, `tsc -p tsconfig.web.json` (also `tsconfig.web-test.json`, `tsconfig.server.json`) from `tools/show-me/` type checks one project.
* Public asset URLs (`/_show-me/feedback.js`, `diagrams-auto.js`, `feedback-auto.js`, the CSS files) are used by artifacts and the show-me skill; keep them stable.

## Check Policy

Add checks deliberately. Every new check must protect repository-owned logic, a Nix evaluation or rendering boundary, or a runtime behavior whose failure has meaningful risk.

Before adding a check, state the regression it catches and why an existing evaluation, build, or check does not catch it.

Do not add checks that only restate declarative configuration, confirm that a listed package or file was installed, or assert an exact value copied from the same Nix source. Home Manager evaluation and builds cover ordinary wiring.

Use smoke tests for risky integration behavior such as process cleanup, lifecycle handling, permissions, secret boundaries, runtime compatibility, and interactions between extensions. For third-party packages, test only the behavior this repository relies on across those boundaries, not the package's ordinary upstream behavior.

## Validation

- Use `checks/corpus.nix` only for quick smoke and deterministic structural/configuration checks. Contributors must never add assertions for exact instruction text, policy wording, or production content; inspect generated output directly instead.
- Build production instruction packages and inspect their generated output directly:
  - `just agent-build`: build the rendered production instruction package to `./result`.
- `HOST=deskapp ./x home check`: evaluate the current Home Manager configuration.
