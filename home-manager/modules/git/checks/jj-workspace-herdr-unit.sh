# Behavioral suite for the Herdr side of the jj workspace utilities: jj-workspace-herdr (the
# `jjwh` open command) and jj-workspace-delete (the `jjwd` delete command).
#
# Both commands drive herdr-core through `hc` only, which may run on another machine than the
# Herdr window. The suite runs the real commands against a temporary jj repository with a
# recording `hc` stub on PATH. Each recorded line keeps its arguments separate
# (`hc|run|--bg|…`), so a split or misquoted argument cannot pass as the right call.
#
# It covers the regressions that bite: the command contract, reloading an already-open
# workspace instead of starting a second terminal, the delete ordering, workspace names with
# spaces, and hosts without herdr-core. It is deliberately not exhaustive.

command -v jq >/dev/null || { echo "FATAL: jq not on PATH" >&2; exit 1; }

record="$out/record"
: >"$record"

# assert_path <label> present|absent <path>
assert_path() {
  tests=$((tests + 1))
  if { [ "$2" = present ] && [ -d "$3" ]; } || { [ "$2" = absent ] && [ ! -e "$3" ]; }; then
    pass "$1"
  else
    fail "$1" "$2 expected: $3"
  fi
}

# assert_recorded <label> <extended regex matched against whole recorded lines>
assert_recorded() {
  tests=$((tests + 1))
  if grep -Eq -- "$2" "$record"; then
    pass "$1"
  else
    fail "$1" "no recorded line matches: [$2]"$'\n'"       recorded:"$'\n'"$(sed 's/^/         /' "$record")"
  fi
}

# assert_not_recorded <label> <substring that must not appear on any recorded line>
assert_not_recorded() {
  tests=$((tests + 1))
  if grep -Fq -- "$2" "$record"; then
    fail "$1" "unexpectedly recorded a line containing [$2]:"$'\n'"$(sed 's/^/         /' "$record")"
  else
    pass "$1"
  fi
}

# assert_contains <label> <file> <text>
assert_contains() {
  tests=$((tests + 1))
  if grep -Fq -- "$3" "$2"; then
    pass "$1"
  else
    fail "$1" "[$3] not found in:"$'\n'"$(sed 's/^/         /' "$2")"
  fi
}

# new_repo -> prints a fresh repo dir holding a default workspace
new_repo() {
  local repo
  repo=$(init_repo) || return 1
  (
    cd "$repo" || exit 1
    printf 'content\n' >file.txt
    jj commit -m init >/dev/null || exit 1
  ) >&2 || return 1
  printf '%s\n' "$repo"
}

# --- herdr-core stub -----------------------------------------------------------------
# Every call is appended to $STUB_RECORD as `hc|arg|arg|…`. STUB_* variables answer for the
# core; `STUB_HC_BY_ID_<space id>` and `STUB_HC_GET_<address>` answer one space or terminal.
# `kill` also flags whether the workspace folder still existed when it ran, which is what
# pins the delete ordering.
stubs="$out/stubs"
mkdir -p "$stubs"
printf '#!%s\n' "$(command -v bash)" >"$stubs/hc"
cat >>"$stubs/hc" <<'HC'
printf 'hc' >>"$STUB_RECORD"
for arg in "$@"; do printf '|%s' "$arg" >>"$STUB_RECORD"; done
printf '\n' >>"$STUB_RECORD"
if [ -n "${STUB_HC_EXIT:-}" ]; then exit "$STUB_HC_EXIT"; fi
answer=""
case "${1:-}" in
  ls)
    case "$*" in
      *"--label herdr.space="*)
        last="${*: -1}"
        by_id="STUB_HC_BY_ID_${last#herdr.space=}"
        answer="${!by_id:-${STUB_HC_BY_SPACE:-}}"
        ;;
      *) answer="${STUB_HC_ALL:-}" ;;
    esac
    if [ -z "$answer" ]; then answer='{"terminals":[]}'; fi
    printf '%s\n' "$answer"
    ;;
  get)
    by_address="STUB_HC_GET_${*: -1}"
    answer="${!by_address:-}"
    if [ -z "$answer" ]; then answer='{"labels":{}}'; fi
    printf '%s\n' "$answer"
    ;;
  kill)
    if [ -d "${STUB_KILL_WATCH:-/nonexistent}" ]; then
      printf 'hc.kill-ran-with-workspace-present\n' >>"$STUB_RECORD"
    fi
    ;;
esac
exit 0
HC
chmod +x "$stubs/hc"

# reset_stubs - empty the recording and clear the answers a case configures.
reset_stubs() {
  : >"$record"
  export STUB_RECORD="$record"
  unset STUB_HC_ALL STUB_HC_BY_SPACE STUB_HC_EXIT STUB_KILL_WATCH HC_TERMINAL_ID
  unset "${!STUB_HC_BY_ID_@}" "${!STUB_HC_GET_@}"
}

saved_path="$PATH"
export PATH="$stubs:$PATH"

echo "== jj-workspace-herdr suite =="

repo=$(new_repo) || { echo "FATAL: repo setup failed" >&2; exit 1; }
root=$(realpath "$repo")

# --- a new name creates the workspace and its space --------------------------------
reset_stubs
( cd "$repo" && jj-workspace-herdr brand-new ) >"$out/new.out" 2>"$out/new.err"; rc=$?
assert_true "open: a new workspace succeeds" "$rc"
assert_path "open: creates the jj workspace under .workspaces" present "$root/.workspaces/brand-new"
assert_recorded "open: starts a terminal in the folder, labelled with its space and to be shown" \
  "^hc\|run\|--bg\|--keep\|--no-parent\|--cwd\|[^|]*/\.workspaces/brand-new\|--label\|herdr\.space=sp[0-9a-f]{32}\|--label\|ap\.show=1\$"
assert_not_recorded "open: never drives the Herdr window" "herdr-app"

# --- an already-open workspace starts no second terminal ---------------------------
( cd "$repo" && jj-workspace-add focus-me ) >/dev/null 2>&1 \
  || { echo "FATAL: focus fixture setup failed" >&2; exit 1; }
reset_stubs
export STUB_HC_BY_SPACE='{"terminals":[{"address":"t1"},{"address":"t9"}]}'
export STUB_HC_GET_t9='{"labels":{"herdr.space":"sp9"}}'
( cd "$repo" && jj-workspace-herdr focus-me ) >/dev/null 2>"$out/labelled.err"; rc=$?
assert_true "open: an already opened workspace succeeds" "$rc"
assert_recorded "open: asks for the space's terminals by its derived id" \
  "^hc\|ls\|--json\|--label\|herdr\.space=sp[0-9a-f]{32}\$"
assert_not_recorded "open: starts no second terminal for the same workspace" "hc|run"
assert_contains "open: says the workspace is already open" "$out/labelled.err" "is already open"
assert_recorded "open: asks the window to show the open space" "^hc\|label\|t9\|ap\.show=1$"
assert_not_recorded "open: never asks through a background job without a space" "hc|label|t1|"

# --- a terminal still at the workspace root counts as open -------------------------
reset_stubs
export STUB_HC_ALL="{\"terminals\":[{\"address\":\"t7\",\"cwd\":\"$root/.workspaces/focus-me/sub\"},{\"address\":\"t6\",\"cwd\":\"/elsewhere\"}]}"
export STUB_HC_GET_t7='{"labels":{"herdr.space":"sp7"}}'
( cd "$repo" && jj-workspace-herdr focus-me ) >/dev/null 2>"$out/cwd.err"; rc=$?
assert_true "open: a space left in the folder by someone else succeeds" "$rc"
assert_not_recorded "open: starts no terminal when the folder already has one" "hc|run"
assert_contains "open: reports that workspace as already open" "$out/cwd.err" "is already open"
assert_recorded "open: shows the space through its terminal in the folder" "^hc\|label\|t7\|ap\.show=1$"

# --- workspace names with spaces stay one argument ---------------------------------
reset_stubs
( cd "$repo" && jj-workspace-herdr "ws spaced" ) >/dev/null 2>&1; rc=$?
assert_true "open: a workspace name with a space succeeds" "$rc"
assert_recorded "open: passes the folder with its space as one argument" \
  "^hc\|run\|.*\|--cwd\|[^|]*/\.workspaces/ws spaced\|--label\|herdr\.space=sp[0-9a-f]{32}\|"

# --- an unreachable herdr-core refuses instead of starting a duplicate -------------
reset_stubs
export STUB_HC_EXIT=1
( cd "$repo" && jj-workspace-herdr offline ) >/dev/null 2>"$out/offline.err"; rc=$?
assert_false "open: an unreachable herdr-core fails" "$rc"
assert_contains "open: explains that herdr-core could not be asked" "$out/offline.err" "cannot ask herdr-core"
assert_not_recorded "open: starts no terminal when the lookup failed" "hc|run"

# --- delete removes the workspace, then ends the space's terminals -----------------
( cd "$repo" && jj workspace add --name doomed "$repo/doomed" ) >/dev/null 2>&1 \
  || { echo "FATAL: delete fixture setup failed" >&2; exit 1; }
reset_stubs
export STUB_HC_ALL="{\"terminals\":[{\"address\":\"t5\",\"cwd\":\"$root/doomed\"},{\"address\":\"t9\",\"cwd\":\"/elsewhere\"}]}"
export STUB_HC_BY_SPACE='{"terminals":[{"address":"t5"},{"address":"t4"}]}'
export STUB_KILL_WATCH="$root/doomed"
( cd "$repo" && jj-workspace-delete doomed ) >/dev/null 2>"$out/del.err"; rc=$?
assert_true "delete: an existing workspace succeeds" "$rc"
assert_path "delete: removes the workspace folder" absent "$root/doomed"
assert_recorded "delete: ends every terminal the space held" "^hc\|kill\|t4$"
assert_recorded "delete: ends the first terminal too" "^hc\|kill\|t5$"
assert_not_recorded "delete: ends them only after removing the workspace" "hc.kill-ran-with-workspace-present"
assert_eq "delete: the kills are the last thing done" "hc|kill|t5" "$(tail -n 1 "$record")"

# --- delete run from inside its space ends its own terminal last --------------------
( cd "$repo" && jj workspace add --name inside "$repo/inside" ) >/dev/null 2>&1 \
  || { echo "FATAL: inside fixture setup failed" >&2; exit 1; }
reset_stubs
export STUB_HC_ALL="{\"terminals\":[{\"address\":\"t1\",\"cwd\":\"$root/inside\"}]}"
export STUB_HC_BY_SPACE='{"terminals":[{"address":"t1"},{"address":"t8"},{"address":"t9"}]}'
( cd "$repo" && HC_TERMINAL_ID=t1 jj-workspace-delete inside ) >/dev/null 2>&1; rc=$?
assert_true "delete: run from inside its space succeeds" "$rc"
assert_recorded "delete: ends the space's other terminals" "^hc\|kill\|t8$"
assert_recorded "delete: ends every other terminal" "^hc\|kill\|t9$"
assert_eq "delete: ends the terminal running it last" "hc|kill|t1" "$(tail -n 1 "$record")"

# --- delete closes a window-made space, including tabs outside the folder ----------
( cd "$repo" && jj workspace add --name windowed "$repo/windowed" ) >/dev/null 2>&1 \
  || { echo "FATAL: windowed fixture setup failed" >&2; exit 1; }
reset_stubs
export STUB_HC_ALL="{\"terminals\":[{\"address\":\"t2\",\"cwd\":\"$root/windowed\"},{\"address\":\"t6\",\"cwd\":\"/docs\"},{\"address\":\"t7\",\"cwd\":\"/elsewhere\"}]}"
export STUB_HC_GET_t2='{"labels":{"herdr.space":"spwin","herdr.tab":"tb1"}}'
export STUB_HC_BY_ID_spwin='{"terminals":[{"address":"t2"},{"address":"t6"}]}'
( cd "$repo" && jj-workspace-delete windowed ) >/dev/null 2>&1; rc=$?
assert_true "delete: a space made in the window succeeds" "$rc"
assert_recorded "delete: asks for the folder terminal's space" "^hc\|ls\|--json\|--label\|herdr\.space=spwin$"
assert_recorded "delete: ends the terminal in the folder" "^hc\|kill\|t2$"
assert_recorded "delete: ends its space's tab outside the folder" "^hc\|kill\|t6$"
assert_not_recorded "delete: leaves terminals of other spaces" "hc|kill|t7"

# --- an unreachable herdr-core still deletes the workspace -------------------------
( cd "$repo" && jj workspace add --name unreachable "$repo/unreachable" ) >/dev/null 2>&1 \
  || { echo "FATAL: unreachable fixture setup failed" >&2; exit 1; }
reset_stubs
export STUB_HC_EXIT=1
( cd "$repo" && jj-workspace-delete unreachable ) >/dev/null 2>&1; rc=$?
assert_true "delete: an unreachable herdr-core still succeeds" "$rc"
assert_path "delete: removes the folder without herdr-core answers" absent "$root/unreachable"

# --- a workspace without a space deletes without killing anything ------------------
( cd "$repo" && jj workspace add --name spartan "$repo/spartan" ) >/dev/null 2>&1 \
  || { echo "FATAL: spartan fixture setup failed" >&2; exit 1; }
reset_stubs
( cd "$repo" && jj-workspace-delete spartan ) >/dev/null 2>&1; rc=$?
assert_true "delete: a workspace with no space succeeds" "$rc"
assert_path "delete: removes the workspace folder" absent "$root/spartan"
assert_not_recorded "delete: ends no terminal when no space exists" "hc|kill"

# --- delete abandons the workspace's own project link ------------------------------
mkdir -p "$out/docs"
printf 'plan\n' >"$out/docs/plan.md"

# add_project_workspace <name> -> commit id of a project link committed in a new workspace
add_project_workspace() {
  jj -R "$root" workspace add --name "$1" -r @- "$root/$1" >/dev/null 2>&1 || return 1
  ln -s "$out/docs" "$root/$1/proj"
  jj -R "$root/$1" commit -m "private: proj - $1" >/dev/null 2>&1 || return 1
  rev_of @- commit_id -R "$root/$1"
}

# A name with a space checks the workspace revset quoting.
project=$(add_project_workspace 'proj clean') || { echo "FATAL: project fixture setup failed" >&2; exit 1; }
reset_stubs
( cd "$repo" && jj-workspace-delete 'proj clean' ) >/dev/null 2>&1; rc=$?
assert_true "project: deleting a workspace with a project link succeeds" "$rc"
assert_eq "project: the link of a clean workspace is abandoned" "" "$(rev_of "commit_id($project) & visible()" commit_id -R "$root")"
assert_eq "project: the linked documents are kept" "plan" "$(cat "$out/docs/plan.md")"

# Work and unsnapshotted edits survive, without the link below them.
project=$(add_project_workspace dirty) || { echo "FATAL: project fixture setup failed" >&2; exit 1; }
printf 'work\n' >"$root/dirty/work.txt"
jj -R "$root/dirty" commit -m 'unreviewed: work' >/dev/null 2>&1
work=$(rev_of @- change_id -R "$root/dirty")
printf 'wip\n' >"$root/dirty/wip.txt"
( cd "$repo" && jj-workspace-delete dirty ) >/dev/null 2>&1; rc=$?
assert_true "project: deleting a dirty workspace succeeds" "$rc"
assert_eq "project: the link of a dirty workspace is abandoned" "" "$(rev_of "commit_id($project) & visible()" commit_id -R "$root")"
assert_eq "project: work no longer contains the link" $'file.txt\nwork.txt' "$(cd "$root" && jj file list -r "$work")"
assert_eq "project: unsnapshotted edits are recovered" "wip" "$(cd "$root" && jj file show -r 'files(wip.txt)' wip.txt)"

# A link that another workspace or a bookmark builds on stays.
project=$(add_project_workspace shared) || { echo "FATAL: project fixture setup failed" >&2; exit 1; }
jj -R "$root" workspace add --name sharer -r "commit_id($project)" "$root/sharer" >/dev/null 2>&1
( cd "$repo" && jj-workspace-delete shared ) >/dev/null 2>&1; rc=$?
assert_true "project: deleting a workspace with a shared link succeeds" "$rc"
assert_eq "project: a link shared with another workspace is kept" "$project" "$(rev_of "commit_id($project) & visible()" commit_id -R "$root")"

project=$(add_project_workspace booked) || { echo "FATAL: project fixture setup failed" >&2; exit 1; }
jj -R "$root" bookmark create booked -r "commit_id($project)" >/dev/null 2>&1
( cd "$repo" && jj-workspace-delete booked ) >/dev/null 2>&1; rc=$?
assert_true "project: deleting a workspace with a bookmarked link succeeds" "$rc"
assert_eq "project: a bookmarked link is kept" "$project" "$(rev_of "commit_id($project) & visible()" commit_id -R "$root")"

# --- hosts without herdr-core stay usable -----------------------------------------
# Only meaningful where no herdr-core is installed (the check sandbox); nothing in PATH can
# hide an installed binary from `command -v`.
ambient_hc=$(PATH="$saved_path" command -v hc 2>/dev/null || true)
if [ -n "$ambient_hc" ]; then
  echo "skip - herdr-core is installed at $ambient_hc; the no-core case needs a host without it"
else
  reset_stubs
  ( export PATH="$saved_path"
    cd "$repo" && jj-workspace-herdr ghost
  ) >/dev/null 2>"$out/nohc.err"; rc=$?
  assert_false "open: refuses without herdr-core" "$rc"
  assert_path "open: creates no workspace without herdr-core" absent "$root/.workspaces/ghost"
  assert_contains "open: names herdr-core as the missing piece" "$out/nohc.err" "herdr-core (hc)"

  ( cd "$repo" && jj workspace add --name lonely "$repo/lonely" ) >/dev/null 2>&1
  ( export PATH="$saved_path"
    cd "$repo" && jj-workspace-delete lonely
  ) >/dev/null 2>&1; rc=$?
  assert_true "delete: still deletes without herdr-core" "$rc"
  assert_path "delete: removes the workspace folder without herdr-core" absent "$root/lonely"
fi

# --- argument guards ---------------------------------------------------------------
reset_stubs
( cd "$repo" && jj-workspace-herdr one two ) >/dev/null 2>&1; rc=$?
assert_false "open: two arguments are rejected" "$rc"
( cd "$repo" && jj-workspace-herdr "" ) >/dev/null 2>&1; rc=$?
assert_false "open: an empty name is rejected" "$rc"
( cd "$repo" && jj-workspace-delete default ) >/dev/null 2>&1; rc=$?
assert_false "delete: the default workspace is refused" "$rc"
assert_eq "guards: rejected arguments reach no Herdr CLI" "" "$(cat "$record")"

PATH="$saved_path"

finish
