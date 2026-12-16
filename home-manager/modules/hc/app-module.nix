{
  config,
  lib,
  pkgs,
  ...
}:

let
  cfg = config.dotfiles.herdr-app;
  jsonFormat = pkgs.formats.json { };

  # Names the app ships and rewrites on start, and the herdr-app version they were verified against.
  # A managed entry with one of these names would be renamed or overwritten by the app.
  shipped = import ./shipped.nix;

  clashes = shipped: managed: lib.filter (name: lib.elem name shipped) (lib.attrNames managed);
  assertNoShipped = kind: shipped: managed: {
    assertion = clashes shipped managed == [ ];
    message = "dotfiles.herdr-app.${kind}: names ${lib.concatStringsSep ", " (clashes shipped managed)} are shipped by herdr-app and rewritten on start. Pick another name.";
  };
in
{
  options.dotfiles.herdr-app = {
    package = lib.mkOption {
      type = lib.types.nullOr lib.types.package;
      default = null;
      description = ''
        The herdr-app package to install. A home build warns when its version differs from the version the
        own mods, layouts, keymap and reserved names were last verified against (`shipped.nix`).
      '';
    };

    settings = lib.mkOption {
      type = lib.types.submodule {
        freeformType = jsonFormat.type;
      };
      default = { };
      description = "herdr-app settings declared in nix. They are merged into the live settings.json at activation: declared values win, keys the app or a person wrote survive.";
    };

    keys = lib.mkOption {
      type = lib.types.submodule {
        freeformType = jsonFormat.type;
      };
      default = { };
      description = "Complete herdr-app keymap, rendered to keys.json. A partial map silently unbinds every key it omits.";
    };

    mods = lib.mkOption {
      type = lib.types.attrsOf (lib.types.either lib.types.path lib.types.str);
      default = { };
      description = ''
        Mods linked into herdr-app/mods, name to mod directory. Each is one whole-directory symlink, never
        per-file links, which break relative imports. A mutable target (mkOutOfStoreSymlink) receives the
        typings the app writes into a mod folder; a store target is read-only, so the typings write fails
        quietly and the mod still loads. Names shipped by herdr-app are rejected.
      '';
    };

    layouts = lib.mkOption {
      type = lib.types.attrsOf (lib.types.either lib.types.path lib.types.str);
      default = { };
      description = ''
        Layouts linked into herdr-app/layouts, name to JSON file, one link per file. Clicks (sizes, active
        panel) persist in layouts/.state either way. A store target is read-only: docking a new mod,
        layout.set and layout.reset fail, and a layout without node ids logs a keep_ids warning at each load.
        Clone it into an own layout to customize. Names shipped by herdr-app are rejected.
      '';
    };

    themes = lib.mkOption {
      type = lib.types.attrsOf (lib.types.either lib.types.path lib.types.str);
      default = { };
      description = ''
        Themes linked into herdr-app/themes, name to JSON file, one link per file. A shared layout that names
        a theme it ships does not apply without it. Names shipped by herdr-app are rejected.
      '';
    };
  };

  config = {
    home.packages = lib.optional (cfg.package != null) cfg.package;

    warnings = lib.optional (cfg.package != null && cfg.package.version != shipped.version) ''
      herdr-app ${cfg.package.version} is installed, but AP's Herdr setup was last updated for
      ${shipped.version} (home-manager/modules/hc/shipped.nix), so the own mods, layouts and keymap
      were never checked against this release. Run the herdr-update-check skill: it reports what the
      shipped mods and layouts changed, ports what you approve, then updates shipped.nix.
    '';

    assertions = [
      (assertNoShipped "mods" shipped.mods cfg.mods)
      (assertNoShipped "layouts" shipped.layouts cfg.layouts)
      (assertNoShipped "themes" shipped.themes cfg.themes)
    ];

    xdg.configFile = {
      "herdr-app/keys.json" = lib.mkIf (cfg.keys != { }) {
        source = jsonFormat.generate "herdr-app-keys.json" cfg.keys;
      };
    }
    // lib.mapAttrs' (
      name: source: lib.nameValuePair "herdr-app/mods/${name}" { inherit source; }
    ) cfg.mods
    // lib.mapAttrs' (
      name: source: lib.nameValuePair "herdr-app/layouts/${name}.json" { inherit source; }
    ) cfg.layouts
    // lib.mapAttrs' (
      name: source: lib.nameValuePair "herdr-app/themes/${name}.json" { inherit source; }
    ) cfg.themes;

    # Merged rather than linked: herdr-app writes settings.json itself (Settings UI, zoom keys) and
    # applies it live, so a store symlink would be rewritten into the store.
    home.activation.herdrAppSettings = lib.mkIf (cfg.settings != { }) (
      lib.hm.dag.entryAfter [ "linkGeneration" ] (
        lib.hm.generators.mkImpureConfigMerger {
          inherit pkgs;
          format = "json";
          empty = "{}";
          jqOperation = "$dynamic * $static";
          path = "${config.xdg.configHome}/herdr-app/settings.json";
          staticSettings = jsonFormat.generate "herdr-app-settings.json" cfg.settings;
        }
      )
    );
  };
}
