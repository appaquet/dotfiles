{ config, ... }:

let
  breakglassPath = name: config.sops.secrets."ssh/${name}".path;

  # Identities are tried in order: new RSA keys before the old ed25519 ones,
  # and 1Password keys before breakglass keys so passphrase prompts only
  # happen on fallback.
  githubIdentities = [
    "~/.ssh/github_1pw_rsa.pub"
    "~/.ssh/github_1pw.pub"
    (breakglassPath "github_breakglass")
    (breakglassPath "github_breakglass_old")
  ];

  machineIdentities = [
    "~/.ssh/ssh_1pw_rsa.pub"
    "~/.ssh/ssh_1pw.pub"
    (breakglassPath "ssh_breakglass")
    (breakglassPath "ssh_breakglass_old")
  ];

  homelabMachine = {
    ForwardAgent = true;
    IdentityFile = machineIdentities;
  };
in
{
  imports = [
    ./ssh-agent.nix
  ];

  sops.secrets = {
    "ssh/github_breakglass".sopsFile = config.sops.secretsFiles.common;
    "ssh/github_breakglass_old".sopsFile = config.sops.secretsFiles.common;
    "ssh/ssh_breakglass".sopsFile = config.sops.secretsFiles.common;
    "ssh/ssh_breakglass_old".sopsFile = config.sops.secretsFiles.common;
  };

  # Public keys: 1Password ones select which agent key ssh offers; breakglass
  # ones are references for authorized_keys and GitHub.
  home.file = {
    ".ssh/github_1pw_rsa.pub".text =
      "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAACAQCaAYhacxCQfLFipNoRqrX2HKjIafsL2xVHVDoCeIQ5HTFKB0V6yxq+RSA+bxeTi9t9+hKix06IJSGl4A8PicIKHf7+OZOfDb8f3KfRv/IQC+BWBG417N6VrZ7VcAHkxtogznbK9gU3gJb0wlFjcLYU/f2pbBLCqibgRDDYf+rSYYjNykCqW/Zgb7P+yGd5XShpjEII3wy5j6qpEnnZGzc7aogznCT8MkR7cSm8gV75mthRFobDiOxwpGxB/gW5qtwRoV0N+dO5lyg/0/p2+y6Ga+v+McFLkYVptWjaL/ireeojys+6o8pnt3agai8uPXVakPWfG3hIXzDxLCXRxx/m0nN/m1ksh6br64wpSn+NjTLxR4dFnUIuwUy+nVDnwEVZvadFDeYvdgsRnlLRXReSn2m0RTBRCx7YELQj74yB0qU89UgdlRGx6qIMbilP4+Da6eIypZWNug6MI1v0wdeSJV2CQqr4zH0n3gMiptISKt6RkWu5iuX75DPCYJ0aKLgukGDwFdh1sRKlJWDB5IVqUHRetzwyhIyCTCCG1M64GMrbMeyiTHnDhCg4D/WQAkTXIUMPzaQd5+B0eOw63lVJGUWE5kp4Mr0IR4tk6eVb4LSx+hDego3NDddNs4YYLmjpbcvt0Jkn76xkfWeDvnFfL9Ro/rUT7YajY+AtS5gUxw== github 1pw rsa";
    ".ssh/github_1pw.pub".text =
      "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEGTenIFYqvhJQe8ibdZvvjvdPJVimkTmKe14MlZgMR7 github 1pw";
    ".ssh/github_breakglass_rsa.pub".text =
      "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAACAQC8MF7F+YGtvzEImw+PvxFxk0xSorG1TxP+3ahFIaFbpjkesYS9poYSR7hj96FZBhn8O3FWcaBz+lof2JXGFB32D395AxlCSCQejGJHTIpQptDKpIDiIzThoQaMCI8WwI1ZEOukbq7Flywpew+K+1xmDakQg8DT7G8RYMZGCE0cnv0u8wKFyDy66o3JdIcajUunlt8kUUeBiQCgPmxgElx/p4ydC2xJY/ue245vIwrx6+V0qolXWI08C659SX33L4NaJGfkbHnf+RfKhZxnc0kwgnIF+cqeZVbULmKsL9s2ZM02F06ML3XM+p/aFhGYOr/XoDEPEs+aPdhM/q6V4GHLwx/FuD2larpeH8XxhcvYOaRRwT0XKhz/gtOUMr8OzN+Y1bkpKDmD8Xit1FcHaiC9TCCBer9Vf1OZ8nb7lMUKlEynUqslquHPfA7/q76ZMQ+JvdgpBG0TreAJG9ZHWGUOMSKS1qBkLzQS3abeMmXVYSACvceWJGfa95CRV6BjyFhzKtfGwoES7MxAUdjCU8m61+njj6+98hjBSkeB6OTVXvRNlv3zyNf9FcYttEs+hNe8V/HYTb1LpwSSr1cTPxdXsmLa8T7zlgCGjk81sHsslyOag0lpIRV/tC/0osxuSdUjSLafhNN52Jm6oqfJVF1GLVxGGXsaWCQOP2ALa0RQuw== github breakglass rsa";
    ".ssh/ssh_1pw_rsa.pub".text =
      "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAACAQD9BeAH7rTrZA6rKB28a5q5z6IgX3dhavTLanGXro9bPjN+II49n/1NvJjeqx2hdcXEVby7u4CgmvpvJ7M3FjIgqVIMDmZsFqZFdeM0gAJqGz3+s4cVP1PAEZPTIg8QZ0b4HSVQR6ytzYZktbEfDNgLbfNG5tJYXHwhIEcH9BusPJ+OO0+c2H0PFHtiITF3NDgmYGPrMdbf+L99CnoOU7CboBngLmkJxaLw5bwAiAJQI9FDyU/WKpaFEHEzh0Yz13ObfsXF8GLMz6YxjNbEnWoFQ4MiI2VkHHZsjagQvP274nk5htFGq0XhP0GraCVnw39FUH614bBWSurv2pvcsAdqA24Q/XNkn9Vx8PrHPoAWy+f4vE7U8UUeefhNnQAAM7wvO/m58WvX+hbb+JT/lOTAGdDgHBpwofi8me8rtV4pXVhUoJ22KH8MHkWQgKYIL8zOWcm01OGHLb7AAlWaVQPdCRlTmva7r9KC0QRlCiiuz59EtsPX+LK/YZBb0YMAAHme6R5t/ZXRJIxSkaD8mqndrOvYL/V8dliklkbtmRpwdihfBE0220iGWyNM9hkP1MaI/mAgujLZigWT0rIDEwVcr7ftACx9rf4z/pcb3K8SkgXOp8GPOOQdAhylRaC4q7U08lBSn1hJCjjDn8WYp6mZlbK1Q7ZJWhaHiixzZjeYTw== ssh 1pw rsa";
    ".ssh/ssh_1pw.pub".text =
      "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHNXBK1YpLeuIKx+tpVLpZOhKbMcqLeMx15SvcBG0jcR ssh 1pw";
    ".ssh/ssh_breakglass_rsa.pub".text =
      "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAACAQDh4YD7d+P40XbwrHmdYRJZsVItdsvfhiepjxPwGlwJW6ElqkuRPfYyj7HqzAlHjhgPV+euANrdMa8/5SM+FX53boC0Mmok6QEJN0SoDEvD8H87rND//M93nagIzg5QX9c0oTwJfz+FANwj0KKWmOD35q7+sRIR6q8/BwpEEdN/o3hds5QWaXF9PcHDhp64qXcbXwBKd7P33WkD0dH5jhJulrTTgxucc+mIJ7G4EFB+YWHToDMJIha5OBy3bvB9OtP4SSh3JNzllXsTZHkidzcKXvYPKmXP8fJKmJgD9Sy8vYAqDkMuzJyMB8zahksKTxYUB4gB34/S/4NZQwYT2EnKqgpZW8juoHMx+wGIO5PLmXeCXvi0duvBZAzkFlC0ZhB6QHlE8/O9SlFey1B2e44pfcKnc21wnc3I+bULsEYkcqN1j/G0iO0tUUvnOpC1R55kmRsjn6UcZpY1GYcZgDvFvkRXCnj1exi8WhwpW3VvuF2sNNB8vuyADahpCW8Xap0jX5e9tQb2z1sXITAzFZjBkXDAxP//Qp3pftRBCqBIdAsKbKD0W46GQdMwTGXWFWlaKRzNlq+hrqkM4kTg28uaA7D5gnuJA5/4Z8p2+Ub4JHKHY/Fi7nKLDeMq7+4yKD/MQL8S48Rd0MBb6Q3zml/+EKcKIpG+bgy2nb0CX1GFXw== ssh breakglass rsa";
    ".ssh/ssh_breakglass_old.pub".text =
      "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIITLlZL+L2M3ckRBajb4lMjRX5K+5EbiAz6uXPkvYAws ssh breakglass";
  };

  programs.ssh = {
    enable = true;
    enableDefaultConfig = false;

    settings = {
      "github.com" = {
        IdentityFile = githubIdentities;
      };

      "mbpapp.n3x.net" = homelabMachine;
      "servapp.n3x.net" = homelabMachine;
      "deskapp.n3x.net" = homelabMachine;
      "exapp.n3x.net" = homelabMachine;
      "piapp.n3x.net" = homelabMachine;
      "vps.n3x.net" = homelabMachine // {
        Port = 22222;
      };
      "piups.n3x.net" = homelabMachine;
      "piprint.n3x.net" = homelabMachine;
      "utm.n3x.net" = homelabMachine;
      "sparkbud1.n3x.net" = homelabMachine;
      "sparkbud2.n3x.net" = homelabMachine;

      "pihole.n3x.net" = {
        User = "root";
      };
      "pikvm.n3x.net" = {
        User = "root";
      };
    };
  };
}
