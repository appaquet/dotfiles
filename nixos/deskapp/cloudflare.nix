{
  inputs,
  pkgs,
  ...
}:
let
  unstable = import inputs.nixpkgs {
    system = pkgs.stdenv.hostPlatform.system;
    config = {
      allowUnfreePackages = [ "cloudflare-warp" ];
    };
  };
in
{
  services.cloudflare-warp = {
    enable = true;
    package = unstable.cloudflare-warp;
  };
  systemd.tmpfiles.rules = [
    "d /usr/sbin 0755 root root -"
    "L+ /usr/sbin/nft - - - - ${pkgs.nftables}/bin/nft"
  ];
}
