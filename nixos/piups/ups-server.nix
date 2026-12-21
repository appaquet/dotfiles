{ config, ... }:
{
  power.ups = {
    enable = true;
    mode = "netserver"; # "netserver" exposes UPS data to network clients

    ups = {
      # Network UPS
      network = {
        description = "CyberPower CP1500 AVR UPS";
        driver = "usbhid-ups";
        port = "auto";

        directives = [
          "vendorid = 0764"
          "productid = 0501"
          "serial = CTHGP2001888"
        ];
      };
    };

    upsd.listen = [
      {
        address = "0.0.0.0";
        port = 3493;
      }
    ];

    users.monuser = {
      upsmon = "primary";
      passwordFile = config.sops.secrets.ups_pw.path;
    };

    upsmon = {
      monitor = {
        network = {
          system = "network";
          type = "primary";
          user = "monuser";
          passwordFile = config.sops.secrets.ups_pw.path;
        };
      };

      settings = {
        MINSUPPLIES = 1;
        RUN_AS_USER = "root";
        SHUTDOWNCMD = "systemctl restart upsd"; # don't restart pi, just upsd
      };
    };
  };
}
