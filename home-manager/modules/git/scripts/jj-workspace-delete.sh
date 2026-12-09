# Remove a workspace from jj, its directory from disk, its private project link, and its Herdr space.
if [ "$#" -gt 1 ] || { [ "$#" -eq 1 ] && [ -z "$1" ]; }; then
  jj_usage 'Usage: jj-workspace-delete [workspace-name]'
fi

if ! name=$(jj-workspace-select "$@"); then
  exit 1
fi

if [ "$name" = "default" ]; then
  jj_usage 'Refusing to delete the default workspace'
fi

root=$(jj-workspace-path default)
if ! ws_root=$(jj-workspace-path "$name"); then
  echo "Could not resolve the path of workspace '$name'" >&2
  exit 1
fi
if [ ! -d "$ws_root" ]; then
  echo "Workspace '$name' directory not found: $ws_root" >&2
  echo "Untrack it manually with: jj workspace forget $name" >&2
  exit 1
fi

# Resolve the Herdr space's terminals while they still know their workspace folder. A failed
# query only costs the space close: the workspace is deleted either way.
space_id=$(jj_herdr_stable_space_id "$root" "$name")
addresses=$(jj_herdr_space_terminals "$space_id" "$ws_root") || addresses=""

# Run from the default workspace so deleting the caller's workspace does not leave this
# process in a removed working directory.
cd "$root"
project=$(jj_commit_id "nearest_proj($(jj_str "$name")@)")
jj -R "$root" workspace remove "$name"

# Abandon the workspace's private project link, unless other work still builds on it.
if [ -n "$project" ]; then
  if [ -n "$(jj_commit_id "commit_id($project) & ::(working_copies() | bookmarks() | remote_bookmarks())")" ]; then
    echo "Keeping project change ${project:0:12}: another workspace or a bookmark builds on it"
  else
    jj abandon -r "commit_id($project)" ||
      echo "jjwd: could not abandon project change ${project:0:12}" >&2
  fi
fi

# Ending a space's terminals closes its tabs, and a space closes with its last tab. Ending the
# shell running jjwd ends jjwd, so that terminal goes last and this stays the final step.
if [ -n "$addresses" ] && jj_herdr_core_available; then
  self="${HC_TERMINAL_ID:-}"
  while IFS= read -r address; do
    if [ -z "$address" ] || [ "$address" = "$self" ]; then
      continue
    fi
    hc kill "$address" >/dev/null 2>&1 ||
      echo "jjwd: could not end terminal '$address' of the Herdr space of '$name'" >&2
  done <<<"$addresses"

  if [ -n "$self" ] && grep -Fxq -- "$self" <<<"$addresses"; then
    hc kill "$self" >/dev/null 2>&1 ||
      echo "jjwd: could not end terminal '$self' of the Herdr space of '$name'" >&2
  fi
fi
