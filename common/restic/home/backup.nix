{
  config,
  lib,
  pkgs,
  ...
}:

let
  cfg = config.dotfiles.restic.backup;
  hostname = cfg.hostname;
  resticLib = import ../../../lib/restic.nix { inherit lib; };

  repoSecret = resticLib.repoSecret hostname;

  backupType = lib.types.submodule {
    options = resticLib.backupTypeOptions // {
      pruneOpts = lib.mkOption {
        type = lib.types.nullOr (lib.types.listOf lib.types.str);
        default = null;
        description = "Override default prune options";
      };

      timeout = lib.mkOption {
        type = lib.types.str;
        default = "6h";
        description = "Maximum backup run duration (coreutils timeout syntax), after which restic is interrupted";
      };
    };
  };

  mkSecrets = name: _backup: {
    ${repoSecret name} = {
      sopsFile = cfg.sopsFile;
    };
  };

  # Wrapper script for restic commands (like NixOS createWrapper)
  mkResticWrapper =
    name: _backup:
    pkgs.writeShellScriptBin "restic-${hostname}-${name}" ''
      set -euo pipefail
      export PATH="${lib.makeBinPath [ pkgs.restic ]}:$PATH"
      export RESTIC_REPOSITORY=$(cat ${config.sops.secrets.${repoSecret name}.path})
      export RESTIC_PASSWORD_FILE=${config.sops.secrets.${resticLib.passwordSecret}.path}
      exec restic "$@"
    '';

  # Backup script that uses the wrapper
  mkBackupScript =
    name: backup:
    let
      wrapper = mkResticWrapper name backup;
      excludeArgs = lib.concatMapStringsSep " " (p: "--exclude '${p}'") (
        (lib.optionals backup.excludeDefaults resticLib.defaultExcludes) ++ backup.exclude
      );
      excludeIfPresentArgs = lib.concatMapStringsSep " " (
        p: "--exclude-if-present '${p}'"
      ) resticLib.defaultExcludeIfPresent;
      lockFile = "${config.xdg.cacheHome}/restic/${hostname}-${name}.lock";
    in
    pkgs.writeShellScriptBin "restic-${hostname}-${name}-backup" ''
      set -euo pipefail

      # Single instance: scheduled runs must not pile up when one is slow. The lock is held
      # through fd 9, inherited by restic, and released when it exits
      mkdir -p "$(dirname ${lockFile})"
      exec 9>${lockFile}
      if ! ${pkgs.flock}/bin/flock -n 9; then
        echo "restic-${hostname}-${name}-backup: another backup is already running, skipping"
        exit 0
      fi

      # Initialize repo if needed (idempotent)
      ${wrapper}/bin/restic-${hostname}-${name} snapshots >/dev/null 2>&1 || ${wrapper}/bin/restic-${hostname}-${name} init

      # Run backup, interrupted with SIGINT past the timeout so restic releases its repository lock
      exec ${pkgs.coreutils}/bin/timeout --signal=INT --kill-after=5m ${backup.timeout} \
        ${wrapper}/bin/restic-${hostname}-${name} backup \
        ${excludeArgs} \
        ${excludeIfPresentArgs} \
        ${lib.concatStringsSep " " (map lib.escapeShellArg backup.paths)} \
        "$@"
    '';

  mkPruneScript =
    name: backup:
    let
      pruneOpts = if backup.pruneOpts != null then backup.pruneOpts else cfg.pruneOpts;
    in
    pkgs.writeShellScriptBin "restic-${hostname}-${name}-prune" ''
      set -euo pipefail
      export RESTIC_REPOSITORY=$(cat ${config.sops.secrets.${repoSecret name}.path})
      export RESTIC_PASSWORD_FILE=${config.sops.secrets.${resticLib.passwordSecret}.path}
      exec ${pkgs.restic}/bin/restic forget ${lib.concatStringsSep " " pruneOpts} --prune "$@"
    '';

  mkReduScript =
    name: _backup:
    pkgs.writeShellScriptBin "redu-${hostname}-${name}" ''
      set -euo pipefail

      export PATH="${
        lib.makeBinPath [
          pkgs.restic
        ]
      }:$PATH"
      export RESTIC_REPOSITORY=$(cat ${config.sops.secrets.${repoSecret name}.path})
      export RESTIC_PASSWORD_FILE=${config.sops.secrets.${resticLib.passwordSecret}.path}
      exec ${pkgs.redu}/bin/redu "$@"
    '';

in
{
  options.dotfiles.restic.backup = {
    enable = lib.mkEnableOption "restic backup scripts";

    hostname = lib.mkOption {
      type = lib.types.str;
      description = "Hostname used in backup naming (required, no config.networking.hostName in home-manager)";
    };

    sopsFile = lib.mkOption {
      type = lib.types.path;
      description = "Sops file containing restic secrets";
    };

    pruneOpts = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = resticLib.defaultPruneOpts;
      description = "Default retention policy for restic forget";
    };

    backups = lib.mkOption {
      type = lib.types.attrsOf backupType;
      default = { };
      description = "Backup jobs";
    };
  };

  config = lib.mkIf cfg.enable {
    sops.secrets = lib.mkMerge (
      [
        {
          ${resticLib.passwordSecret} = {
            sopsFile = cfg.sopsFile;
          };
        }
      ]
      ++ (lib.mapAttrsToList mkSecrets cfg.backups)
    );

    home.packages =
      (lib.mapAttrsToList mkResticWrapper cfg.backups)
      ++ (lib.mapAttrsToList mkBackupScript cfg.backups)
      ++ (lib.mapAttrsToList mkPruneScript cfg.backups)
      ++ (lib.mapAttrsToList mkReduScript cfg.backups);
  };
}
