# herdr-codex-usage: prints this machine's normalized Codex plan usage (see herdr-codex-usage.sh).
# `curl` is a parameter so the offline check can substitute a recording stub.
{
  pkgs,
  curl ? pkgs.curl,
}:

pkgs.writeShellApplication {
  name = "herdr-codex-usage";

  runtimeInputs = [
    curl
    pkgs.jq
    pkgs.coreutils
  ];

  text = builtins.readFile ./herdr-codex-usage.sh;
}
