#!/usr/bin/env bash
# Drift report for AP's Herdr clones: what the shipped herdr-app layouts, mods and keymap changed since
# each own clone was taken, up to a target release (default: the herdr-app the flake pins).
#
# Usage: herdr-drift.sh [version]   (run from the dotfiles checkout root; `just herdr-drift`)
#
# Reads the public upstream repo through a cached git clone; writes nothing in the checkout.
set -euo pipefail

UPSTREAM=https://github.com/herdrdev/herdr-app.git
CACHE=${XDG_CACHE_HOME:-$HOME/.cache}/herdr-drift/herdr-app
APP=home-manager/modules/hc/app
SHIPPED=home-manager/modules/hc/shipped.nix

# Own mods kept on purpose although the shipped main layout dropped their base (the status row).
KEPT="status-bar"

main() {
  [[ -d $APP && -f $SHIPPED ]] || die "run from the dotfiles checkout root"

  local pinned target verified
  pinned=$(nix eval --raw --inputs-from . llm-agents#herdr-app.version 2>/dev/null) ||
    die "could not evaluate the pinned herdr-app version"
  target=${1:-$pinned}
  verified=$(sed -n 's/^ *version = "\(.*\)";/\1/p' "$SHIPPED")

  sync_cache
  has_tag "$target" || die "no upstream tag v$target"

  echo "target $target (pinned $pinned, verified $verified)"
  echo
  report_clones "$target"
  echo
  report_redesign "$target"
  echo
  report_keymap "$verified" "$target"
}

# Clones: one row per own mod or layout carrying `cloned_from`.
report_clones() {
  local target=$1
  printf '%-16s %-28s %s\n' clone base "upstream lines base→$target"
  clones | while IFS=$'\t' read -r kind name base version; do
    local path=defaults/mods/$base
    [[ $kind == layout ]] && path=defaults/layouts/$base.json
    local change
    if ! has_tag "$version"; then
      change="(no upstream tag v$version)"
    elif ! git_c cat-file -e "v$target:$path" 2>/dev/null; then
      change="(base no longer shipped)"
    else
      change=$(lines "v$version" "v$target" "$path")
    fi
    printf '%-16s %-28s %s\n' "$name" "$base@$version" "$change"
  done
}

# Redesign: mods AP's layouts show (directly, or through a clone's base) that the target's shipped
# main layout no longer uses. Own mods without `cloned_from` and kept ones are skipped.
report_redesign() {
  local target=$1 shipped_main
  shipped_main=$(git_c show "v$target:defaults/layouts/main.json" | mods_of)

  echo "redesign (used by own layouts, gone from shipped main@$target):"
  local found=0 mod base
  for mod in $(cat "$APP"/*/layouts/*.json | mods_of | sort -u); do
    [[ " $KEPT " == *" $mod "* ]] && continue
    base=$(base_of "$mod")
    [[ -z $base ]] && continue
    if ! grep -qx "$base" <<<"$shipped_main"; then
      [[ $base == "$mod" ]] && echo "  $mod" || echo "  $mod (clone of $base)"
      found=1
    fi
  done
  ((found)) || echo "  none"
}

# Keymap: AP's keymap is a complete pinned copy, so new default bindings need a manual look.
report_keymap() {
  local from=$1 to=$2
  echo "keymap (defaults/keys*.json, $from→$to):"
  if ! has_tag "$from"; then
    echo "  (no upstream tag v$from)"
    return
  fi
  local change
  change=$(lines "v$from" "v$to" defaults/keys.json defaults/keys.macos.json)
  echo "  $change"
  [[ $change == "no change" ]] ||
    echo "  see: git -C $CACHE diff v$from v$to -- defaults/keys.json defaults/keys.macos.json"
}

# Tab-separated `kind name base version` for every own clone.
clones() {
  local f
  for f in "$APP"/*/mods/*/mod.json; do
    jq -r --arg name "$(basename "$(dirname "$f")")" \
      '.cloned_from // empty | ["mod", $name, .name, .version] | @tsv' "$f"
  done
  for f in "$APP"/*/layouts/*.json; do
    jq -r --arg name "$(basename "$f" .json)" \
      '.cloned_from // empty | ["layout", $name, .name, .version] | @tsv' "$f"
  done
}

# The shipped mod a layout's mod stands for: a clone's base, a shipped mod itself, or empty for an own
# mod that is no clone.
base_of() {
  local mod=$1 f
  for f in "$APP"/*/mods/"$mod"/mod.json; do
    [[ -f $f ]] && { jq -r '.cloned_from.name // empty' "$f"; return; }
  done
  echo "$mod"
}

# Mod names a layout JSON (stdin) references, one per line.
mods_of() {
  jq -r '.. | objects | .mod? // empty | strings' | sort -u
}

# "+A/-D" lines changed between two revisions for the given paths, or "no change".
lines() {
  local from=$1 to=$2
  shift 2
  git_c diff --numstat "$from" "$to" -- "$@" |
    awk '{ a += $1; d += $2 } END { if (a + d == 0) print "no change"; else printf "+%d/-%d\n", a, d }'
}

sync_cache() {
  if [[ -d $CACHE/.git ]]; then
    git_c fetch -q --tags origin
  else
    mkdir -p "$(dirname "$CACHE")"
    git clone -q --filter=blob:none "$UPSTREAM" "$CACHE"
  fi
}

has_tag() {
  git_c rev-parse -q --verify "refs/tags/v$1" >/dev/null
}

git_c() {
  git -C "$CACHE" "$@"
}

die() {
  echo "herdr-drift: $*" >&2
  exit 1
}

main "$@"
