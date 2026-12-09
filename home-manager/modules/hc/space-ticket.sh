# space-ticket: reads or sets the ticket (an issue URL) of the Herdr space this terminal belongs to.
# The ticket is a `space.ticket` hc label on every terminal of the space, which the window's mods show
# as an icon. Works from a space's tab terminal or any of its hc children, on any machine.

usage() {
  cat <<'EOF'
usage: space-ticket [get]       print the space's ticket URL (exit 1 when none is set)
       space-ticket set <url>   set or replace it (http or https)
       space-ticket clear       remove it
EOF
}

main() {
  case "${1:-get}" in
  get) [ $# -le 1 ] || usage_error ;;
  set) [ $# -eq 2 ] || usage_error ;;
  clear) [ $# -eq 1 ] || usage_error ;;
  -h | --help)
    usage
    return 0
    ;;
  *) usage_error ;;
  esac

  # Checked before touching hc: a failed check inside `set_ticket "$(…)"` would clear the ticket.
  local url=""
  if [ "${1:-get}" = set ]; then
    url=$(valid_url "$2") || exit 1
  fi

  [ -n "${HC_TERMINAL_ID:-}" ] || die "not in a Herdr terminal (HC_TERMINAL_ID is unset)"
  command -v hc >/dev/null || die "hc (herdr-core) is not on PATH"

  local space
  space=$(space_of "$HC_TERMINAL_ID") || die "terminal $HC_TERMINAL_ID belongs to no Herdr space"

  local terminals
  mapfile -t terminals < <(space_terminals "$space")

  case "${1:-get}" in
  get) get_ticket "${terminals[@]}" ;;
  set) set_ticket "$url" "${terminals[@]}" ;;
  clear) set_ticket "" "${terminals[@]}" ;;
  esac
}

# Prints the first ticket found on the space's terminals.
get_ticket() {
  local address ticket
  for address in "$@"; do
    ticket=$(hc get --json "$address" | jq -r '.labels["space.ticket"] // empty')
    if [ -n "$ticket" ]; then
      printf '%s\n' "$ticket"
      return 0
    fi
  done
  die "no ticket set for this space"
}

# Labels every terminal of the space with the URL; an empty URL removes the label.
set_ticket() {
  local url=$1 address
  shift
  for address in "$@"; do
    hc label "$address" "space.ticket=$url" >/dev/null || die "could not label terminal $address"
  done

  if [ -n "$url" ]; then
    echo "space-ticket: set to $url"
  else
    echo "space-ticket: cleared"
  fi
}

# The space id of a terminal: its `herdr.space` label, else its nearest labelled hc parent's.
space_of() {
  local address=$1 info space
  while [ -n "$address" ]; do
    info=$(hc get --json "$address") || return 1
    space=$(jq -r '.labels["herdr.space"] // empty' <<<"$info")
    if [ -n "$space" ]; then
      printf '%s\n' "$space"
      return 0
    fi
    address=$(jq -r '.parent // empty' <<<"$info")
  done
  return 1
}

# Live terminals of a space: those labelled with it, then their hc descendants that did not opt into
# another space. Mirrors `spaceTerminals` in the spaces-status mod.
space_terminals() {
  local space=$1 all queue address child own
  all=$(hc ls --json)
  mapfile -t queue < <(hc ls --json --label "herdr.space=$space" | jq -r '.terminals[].address')

  local -A seen=()
  local i=0
  while [ $i -lt ${#queue[@]} ]; do
    address=${queue[$i]}
    i=$((i + 1))
    [ -z "${seen[$address]:-}" ] || continue
    seen[$address]=1
    printf '%s\n' "$address"

    while IFS= read -r child; do
      own=$(hc get --json "$child" | jq -r '.labels["herdr.space"] // empty')
      if [ -z "$own" ] || [ "$own" = "$space" ]; then
        queue+=("$child")
      fi
    done < <(jq -r --arg parent "$address" '.terminals[] | select(.parent == $parent) | .address' <<<"$all")
  done
}

# Prints the trimmed URL when it is an http or https link, else fails with why.
valid_url() {
  local url
  url=$(printf '%s' "$1" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')
  [[ $url =~ ^https?://[^[:space:]/]+([/?#][^[:space:]]*)?$ ]] || die "not an http(s) URL: $1"
  printf '%s\n' "$url"
}

usage_error() {
  usage >&2
  exit 2
}

die() {
  echo "space-ticket: $*" >&2
  exit 1
}

main "$@"
