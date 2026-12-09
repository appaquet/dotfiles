# space-ticket: the command agents use to read or set their Herdr space's ticket (see space-ticket.sh).
# `hc` comes from the herdr-core package installed beside it.
{ pkgs }:

pkgs.writeShellApplication {
  name = "space-ticket";
  runtimeInputs = [
    pkgs.gnused
    pkgs.jq
  ];
  text = builtins.readFile ./space-ticket.sh;
}
