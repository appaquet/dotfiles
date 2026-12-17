# herdr-codex-usage: prints this machine's ChatGPT/Codex plan usage as one normalized JSON payload.
# Reads the local Codex credential (Pi's openai-codex entry first, then Codex CLI's ChatGPT OAuth
# auth file), makes one read-only GET to the fixed usage endpoint, and prints only the mapped
# five-hour and weekly windows. An expired credential stops discovery immediately.

URL=https://chatgpt.com/backend-api/wham/usage
EXPIRY_MARGIN_SECONDS=60
EXPIRY_MARGIN_MS=60000
AUTH_RETRY_DELAY=0.2
API_TIMEOUT_SECONDS=5
USER_AGENT=herdr-codex-usage

AUTH_JSON=""
CRED_TOKEN=""
CRED_ACCOUNT=""

main() {
  umask 077

  select_credential

  local response scope payload
  response=$(fetch_usage "$CRED_TOKEN" "$CRED_ACCOUNT") || die "usage request failed"
  scope="codex-$(printf '%s' "$CRED_ACCOUNT" | sha256sum | cut -c1-8)"
  payload=$(normalize_usage "$response" "$scope") || die "invalid usage response"
  [ -n "$payload" ] || die "no usable usage windows"
  printf '%s\n' "$payload"
}

# Picks the first usable credential: Pi openai-codex, then Codex CLI ChatGPT OAuth. Pi's openai
# entry is not a Codex token and is ignored. An expired credential stops discovery immediately.
select_credential() {
  local pi_auth="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/auth.json"
  local rc=0
  load_auth_json "$pi_auth" || rc=$?
  case $rc in
    0) select_pi_codex ;;
    2) ;;
    *) die "malformed Pi auth file" ;;
  esac
  if [ -z "$CRED_TOKEN" ]; then
    select_codex_cli
  fi
}

select_pi_codex() {
  local entry_type access expires account now_ms claim
  entry_type=$(printf '%s' "$AUTH_JSON" | jq -r '
    ."openai-codex" as $entry
    | if ($entry | type) == "object" then
        (if ($entry.type | type) == "string" then $entry.type else "" end)
      else "" end
  ' 2>/dev/null)
  if [ "$entry_type" != oauth ]; then
    return 0
  fi

  access=$(printf '%s' "$AUTH_JSON" | jq -r '
    ."openai-codex" as $entry
    | if ($entry | type) == "object" then
        (if ($entry.access | type) == "string" then $entry.access else "" end)
      else "" end
  ' 2>/dev/null)
  [ -n "$access" ] || die "malformed Pi openai-codex credential"

  expires=$(printf '%s' "$AUTH_JSON" | jq -r '
    ."openai-codex" as $entry
    | if ($entry | type) == "object" then
        (if ($entry.expires | type) == "number" then $entry.expires else "" end)
      else "" end
  ' 2>/dev/null)
  now_ms=$(( $(date +%s) * 1000 ))
  if ! [[ $expires =~ ^[0-9]+$ ]] || [ "$expires" -le $((now_ms + EXPIRY_MARGIN_MS)) ]; then
    die "Pi openai-codex credential expired"
  fi

  account=$(printf '%s' "$AUTH_JSON" | jq -r '
    ."openai-codex" as $entry
    | if ($entry | type) == "object" then ($entry.accountId // "") else "" end
    | if type == "string" then . else "" end
  ' 2>/dev/null)
  if [ -z "$account" ]; then
    claim=$(jwt_claim "$access" '."https://api.openai.com/auth".chatgpt_account_id // empty') || die "malformed Pi openai-codex credential"
    account=$claim
  fi
  [ -n "$account" ] || die "malformed Pi openai-codex credential"
  validate_header_value "$access" || die "malformed Pi openai-codex credential"
  validate_header_value "$account" || die "malformed Pi openai-codex credential"

  CRED_TOKEN=$access
  CRED_ACCOUNT=$account
}

select_codex_cli() {
  local codex_auth="${CODEX_HOME:-$HOME/.codex}/auth.json"
  local rc=0
  load_auth_json "$codex_auth" || rc=$?
  case $rc in
    0) ;;
    2) die "no usable Codex credential" ;;
    *) die "malformed Codex CLI auth file" ;;
  esac

  local auth_mode access expires account now_s claim
  auth_mode=$(printf '%s' "$AUTH_JSON" | jq -r '.auth_mode | if type == "string" then . else "" end' 2>/dev/null)
  if [ "$auth_mode" != chatgpt ]; then
    die "no usable Codex credential"
  fi

  access=$(printf '%s' "$AUTH_JSON" | jq -r '
    if (.tokens | type) == "object" then (.tokens.access_token // "") else "" end
    | if type == "string" then . else "" end
  ' 2>/dev/null)
  [ -n "$access" ] || die "malformed Codex CLI credential"

  now_s=$(date +%s)
  expires=$(jwt_claim "$access" '.exp // empty') || die "malformed Codex CLI credential"
  if ! [[ $expires =~ ^[0-9]+$ ]] || [ "$expires" -le $((now_s + EXPIRY_MARGIN_SECONDS)) ]; then
    die "Codex CLI credential expired"
  fi

  account=$(printf '%s' "$AUTH_JSON" | jq -r '
    if (.tokens | type) == "object" then (.tokens.account_id // "") else "" end
    | if type == "string" then . else "" end
  ' 2>/dev/null)
  if [ -z "$account" ]; then
    claim=$(jwt_claim "$access" '."https://api.openai.com/auth".chatgpt_account_id // empty') || die "malformed Codex CLI credential"
    account=$claim
  fi
  [ -n "$account" ] || die "malformed Codex CLI credential"
  validate_header_value "$access" || die "malformed Codex CLI credential"
  validate_header_value "$account" || die "malformed Codex CLI credential"

  CRED_TOKEN=$access
  CRED_ACCOUNT=$account
}

# Loads an auth file as an object, retrying once for a partially written file. Returns 2 when absent.
load_auth_json() {
  local path=$1 text attempt
  [ -e "$path" ] || return 2
  for attempt in 1 2; do
    if text=$(cat -- "$path" 2>/dev/null) && printf '%s' "$text" | jq -e 'type == "object"' >/dev/null 2>&1; then
      AUTH_JSON=$text
      return 0
    fi
    if [ "$attempt" -eq 1 ]; then
      sleep "$AUTH_RETRY_DELAY"
    fi
  done
  return 1
}

fetch_usage() {
  local token=$1 account=$2 config response
  config=$(printf 'header = "Authorization: Bearer %s"\nheader = "ChatGPT-Account-Id: %s"\nheader = "Accept: application/json"\nheader = "User-Agent: %s"\n' "$token" "$account" "$USER_AGENT")
  response=$(printf '%s\n' "$config" | curl -q -K - --silent --fail --max-time "$API_TIMEOUT_SECONDS" "$URL" 2>/dev/null) || return 1
  printf '%s' "$response"
}

normalize_usage() {
  local response=$1 scope=$2
  printf '%s' "$response" | jq -c --arg scope "$scope" '
    def normalized:
      if type != "object" then empty
      elif (.limit_window_seconds | type) != "number" then empty
      elif (.used_percent | type) != "number" then empty
      else
        {
          key: (if .limit_window_seconds == 18000 then "five_hour"
                elif .limit_window_seconds == 604800 then "seven_day"
                else null end),
          value: {
            used_percentage: (.used_percent | if . < 0 then 0 elif . > 100 then 100 else . end),
            resets_at: (if (.reset_at | type) == "number" then .reset_at else 0 end)
          }
        }
      end;

    (.rate_limit? // {}) as $rl
    | (if ($rl | type) == "object" then [$rl.primary_window?, $rl.secondary_window?] else [] end)
    | map(select(. != null) | normalized)
    | map(select(.key != null))
    | if length == 0 then empty
      else { scope: $scope, rate_limits: (map({(.key): .value}) | add) } end
  ' 2>/dev/null
}

jwt_claim() {
  local token=$1 filter=$2 part payload
  case $token in
    *.*.*) ;;
    *) return 1 ;;
  esac
  part=${token#*.}
  part=${part%%.*}
  case $(( ${#part} % 4 )) in
    2) part="${part}==" ;;
    3) part="${part}=" ;;
    0) ;;
    *) return 1 ;;
  esac
  payload=$(printf '%s' "$part" | tr '_-' '/+' | base64 -d 2>/dev/null) || return 1
  printf '%s' "$payload" | jq -r "$filter" 2>/dev/null
}

validate_header_value() {
  local value=$1
  case $value in
    ""|*'"'*|*\\*|*$'\n'*|*$'\r'*) return 1 ;;
  esac
  return 0
}

die() {
  printf 'herdr-codex-usage: %s\n' "$1" >&2
  exit 1
}

main "$@"
