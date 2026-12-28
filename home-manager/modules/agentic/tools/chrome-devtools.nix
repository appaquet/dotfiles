{ mcp-npx, pkgs }:

# Headless Chrome launcher for the chrome-devtools MCP server, with per-OS browser binary and profile paths.
let
  isDarwin = pkgs.stdenv.hostPlatform.isDarwin;

  browserPath =
    if isDarwin then
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    else
      "${pkgs.chromium}/bin/chromium";

  # Expanded by the shell at launch so the paths follow the invoking user's home.
  dataDir =
    if isDarwin then
      "$HOME/Library/Application Support/chrome-devtools-mcp"
    else
      "\${XDG_DATA_HOME:-$HOME/.local/share}/chrome-devtools-mcp";
in
pkgs.writeShellScriptBin "mcp-chrome-headless" ''
  browser_path=${pkgs.lib.escapeShellArg browserPath}
  if [ ! -x "$browser_path" ]; then
    printf 'mcp-chrome-headless: browser executable not found: %s\n' "$browser_path" >&2
    exit 1
  fi

  data_dir="${dataDir}"
  profile_dir="$data_dir/profile"
  mkdir -p "$profile_dir"

  ${pkgs.lib.optionalString (!isDarwin) ''
    # Keeps Chromium's config and crash reports inside the headless browser data directory.
    export XDG_CONFIG_HOME="$data_dir/config"
  ''}

  # Chromium's namespace sandbox cannot start inside nono, so the outer nono sandbox isolates it instead.
  chrome_args=()
  if [ -n "''${NONO_CAP_FILE:-}" ]; then
    chrome_args+=(--chrome-arg=--no-sandbox)
  fi

  exec ${mcp-npx}/bin/mcp-npx -y chrome-devtools-mcp@latest \
    --headless \
    --executable-path "$browser_path" \
    --user-data-dir "$profile_dir" \
    --chrome-arg=--password-store=basic \
    "''${chrome_args[@]}" \
    "$@"
''
