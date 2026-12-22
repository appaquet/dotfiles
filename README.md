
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

## Cheat sheets

* [neovim](./docs/cheatsheets/nvim.md)
* [fish](./docs/cheatsheets/fish.md)
* [tmux](./docs/cheatsheets/tmux.md)
* [troubleshooting](./docs/troubleshooting.md)
