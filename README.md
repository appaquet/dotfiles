
# appaquet's dotfiles

This is the home of my dotfiles, where I manage my common setup across my machines (macOS, Linux
desktop, and Raspberry Pis).

## Setup

For setup instructions, see [install docs](./docs/install.md).

## Checking without private access

The `secrets` and `dotblip` inputs are private. This evaluates every configuration with public stubs instead (`HOST` can
be any machine listed in [`x`](./x)):

```sh
HOST=deskapp STUB_PRIVATE=1 ./x check
```

## Running my Pi setup elsewhere

`pi-stubbed` is my Pi coding agent setup without my secrets, for places like an eval sandbox. It needs `git` and npm
access, keeps its state in `~/.local/state/pi-stubbed` (or `PI_CODING_AGENT_DIR`), and takes model keys from the
environment:

```sh
OPENCODE_API_KEY=... nix run github:appaquet/dotfiles#pi-stubbed \
  --override-input secrets "github:appaquet/dotfiles?dir=secrets-stub" -- --print "Say hi"
```

From another flake, replace the input once:

```nix
inputs.dotfiles.url = "github:appaquet/dotfiles";
inputs.dotfiles.inputs.secrets.url = "github:appaquet/dotfiles?dir=secrets-stub";
```

## Cheat sheets

* [neovim](./docs/cheatsheets/nvim.md)
* [fish](./docs/cheatsheets/fish.md)
* [tmux](./docs/cheatsheets/tmux.md)
* [troubleshooting](./docs/troubleshooting.md)
