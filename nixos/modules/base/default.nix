{ pkgs, inputs, ... }:

{
  imports = with inputs.self.modules.nixos; [
    cachix
    restic
    ups
    network-bridge
    netconsole
    virt-gpu-passthrough
  ];

  time.timeZone = "America/Toronto";
  i18n.defaultLocale = "en_CA.UTF-8";

  nixpkgs.config.allowUnfree = true;

  nix = {
    settings = {
      experimental-features = [
        "flakes"
        "nix-command"
        "fetch-closure"
      ];
      keep-outputs = true;
      keep-derivations = true;
      builders-use-substitutes = true; # allow use of cached builds, require fast internet
      trusted-users = [ "@wheel" ];
    };
    optimise.automatic = true;
    gc = {
      automatic = true;
      dates = "weekly";
      options = "--delete-older-than 14d";
    };
  };

  users.users.appaquet = {
    isNormalUser = true;
    shell = pkgs.fish;
    description = "appaquet";
    initialHashedPassword = "$6$uSbRbP1Opxd.KZpA$X1E0fu4Jz7wTdIKgie4XvoeavFRSShUT6qCmlPJt02nxDdmLlc2BPGetuPwxmRWxzq1u5UkLde6A99eQQ00Gu1";

    homeMode = "0755"; # virt access to var files

    extraGroups = [
      "networkmanager"
      "wheel"
    ];

    openssh.authorizedKeys.keys = [
      "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAACAQD9BeAH7rTrZA6rKB28a5q5z6IgX3dhavTLanGXro9bPjN+II49n/1NvJjeqx2hdcXEVby7u4CgmvpvJ7M3FjIgqVIMDmZsFqZFdeM0gAJqGz3+s4cVP1PAEZPTIg8QZ0b4HSVQR6ytzYZktbEfDNgLbfNG5tJYXHwhIEcH9BusPJ+OO0+c2H0PFHtiITF3NDgmYGPrMdbf+L99CnoOU7CboBngLmkJxaLw5bwAiAJQI9FDyU/WKpaFEHEzh0Yz13ObfsXF8GLMz6YxjNbEnWoFQ4MiI2VkHHZsjagQvP274nk5htFGq0XhP0GraCVnw39FUH614bBWSurv2pvcsAdqA24Q/XNkn9Vx8PrHPoAWy+f4vE7U8UUeefhNnQAAM7wvO/m58WvX+hbb+JT/lOTAGdDgHBpwofi8me8rtV4pXVhUoJ22KH8MHkWQgKYIL8zOWcm01OGHLb7AAlWaVQPdCRlTmva7r9KC0QRlCiiuz59EtsPX+LK/YZBb0YMAAHme6R5t/ZXRJIxSkaD8mqndrOvYL/V8dliklkbtmRpwdihfBE0220iGWyNM9hkP1MaI/mAgujLZigWT0rIDEwVcr7ftACx9rf4z/pcb3K8SkgXOp8GPOOQdAhylRaC4q7U08lBSn1hJCjjDn8WYp6mZlbK1Q7ZJWhaHiixzZjeYTw== ssh 1pw rsa"
      "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAACAQDh4YD7d+P40XbwrHmdYRJZsVItdsvfhiepjxPwGlwJW6ElqkuRPfYyj7HqzAlHjhgPV+euANrdMa8/5SM+FX53boC0Mmok6QEJN0SoDEvD8H87rND//M93nagIzg5QX9c0oTwJfz+FANwj0KKWmOD35q7+sRIR6q8/BwpEEdN/o3hds5QWaXF9PcHDhp64qXcbXwBKd7P33WkD0dH5jhJulrTTgxucc+mIJ7G4EFB+YWHToDMJIha5OBy3bvB9OtP4SSh3JNzllXsTZHkidzcKXvYPKmXP8fJKmJgD9Sy8vYAqDkMuzJyMB8zahksKTxYUB4gB34/S/4NZQwYT2EnKqgpZW8juoHMx+wGIO5PLmXeCXvi0duvBZAzkFlC0ZhB6QHlE8/O9SlFey1B2e44pfcKnc21wnc3I+bULsEYkcqN1j/G0iO0tUUvnOpC1R55kmRsjn6UcZpY1GYcZgDvFvkRXCnj1exi8WhwpW3VvuF2sNNB8vuyADahpCW8Xap0jX5e9tQb2z1sXITAzFZjBkXDAxP//Qp3pftRBCqBIdAsKbKD0W46GQdMwTGXWFWlaKRzNlq+hrqkM4kTg28uaA7D5gnuJA5/4Z8p2+Ub4JHKHY/Fi7nKLDeMq7+4yKD/MQL8S48Rd0MBb6Q3zml/+EKcKIpG+bgy2nb0CX1GFXw== ssh breakglass rsa"
      "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHNXBK1YpLeuIKx+tpVLpZOhKbMcqLeMx15SvcBG0jcR ssh 1pw"
      "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIITLlZL+L2M3ckRBajb4lMjRX5K+5EbiAz6uXPkvYAws ssh breakglass"
    ];
  };
  programs.fish.enable = true;

  # Enable sudo, and allow passwordless sudo when SSH'ing with user-defined keys
  security.sudo.enable = true;
  security.sudo.wheelNeedsPassword = true;
  security.pam.sshAgentAuth = {
    enable = true;
    authorizedKeysFiles = [ "/etc/ssh/authorized_keys.d/%u" ];
  };

  services.openssh = {
    enable = true;
    settings = {
      Macs = [
        "hmac-sha2-512-etm@openssh.com" # default
        "hmac-sha2-256-etm@openssh.com" # default
        "umac-128-etm@openssh.com" # default
        "hmac-sha2-512" # echo compatibility
        "hmac-sha2-256" # echo compatibility
      ];
    };
  };

  # Enable linger
  # See https://discourse.nixos.org/t/adding-nixos-option-for-systemd-user-lingering/28762/3
  systemd.tmpfiles.rules = [
    "f /var/lib/systemd/linger/appaquet"
  ];

  # Clean tmp dir on boot
  boot.tmp.cleanOnBoot = true;

  # Allow running external dynamically binaries
  # nix-ld replaces interpreter and automatically link with nix libs
  programs.nix-ld.enable = true;
  programs.nix-ld.libraries = with pkgs; [
    stdenv.cc.cc
    zlib
  ];

  # System wide packages
  environment.systemPackages = with pkgs; [
    lsof
    pciutils # lspci
    usbutils # lsusb
    curl
    git
    neovim
    disko
  ];

  # Some programs (ex: Go) expects /etc/mime.types
  environment.etc."mime.types".source = "${pkgs.mailcap}/etc/mime.types";

  # Run fstrim weekly
  services.fstrim.enable = true;

  # Networking
  services.tailscale.enable = true;
  systemd.services.NetworkManager-wait-online.enable = false; # cause more issues than it solves
}
