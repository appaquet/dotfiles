# Open a workspace in Herdr, creating the workspace and its Herdr space when needed.
if [ "$#" -gt 1 ] || { [ "$#" -eq 1 ] && [ -z "$1" ]; }; then
  jj_usage 'Usage: jj-workspace-herdr [workspace-name]'
fi

if ! jj_herdr_core_available; then
  jj_usage 'jjwh: herdr-core (hc) is not installed on this host'
fi

name=$(jj_resolve_or_create_workspace "$@")
repo=$(jj-workspace-path default)
root=$(jj-workspace-path "$name")

space_id=$(jj_herdr_stable_space_id "$repo" "$name")

if ! terminals=$(jj_herdr_space_terminals "$space_id" "$root"); then
  jj_usage "jjwh: cannot ask herdr-core (hc) about workspace '$name'; is its core running?"
fi

# The ap.show label asks the Herdr window to switch to the terminal's space; the window's
# spaces-status mod does it once, then removes the label. Going through hc keeps this
# working when jjwh runs on another machine than the window.
# Only a terminal shown in a space can name it: background jobs in the folder carry no space.
if [ -n "$terminals" ]; then
  shown=""
  while IFS= read -r address; do
    if hc get --json "$address" 2>/dev/null | jq -e '.labels["herdr.space"]' >/dev/null 2>&1; then
      shown="$address"
      break
    fi
  done <<<"$terminals"

  if [ -n "$shown" ] && hc label "$shown" ap.show=1 >/dev/null 2>&1; then
    echo "jjwh: workspace '$name' is already open in Herdr, showing it" >&2
  else
    echo "jjwh: workspace '$name' is already open in Herdr, but could not ask to show it" >&2
  fi
  exit 0
fi

# Herdr owns spaces, so the terminal itself carries the space it belongs to: the window adopts
# it into that space on its next listing, even when the window is closed or on another machine.
# No parent, so closing the shell that ran jjwh leaves the workspace terminal running.
if ! out=$(hc run --bg --keep --no-parent --cwd "$root" \
  --label "herdr.space=$space_id" --label ap.show=1 2>&1); then
  echo "jjwh: failed to start a terminal for workspace '$name' in Herdr:" >&2
  printf '%s\n' "$out" >&2
  exit 1
fi

echo "jjwh: opened workspace '$name' in Herdr" >&2
