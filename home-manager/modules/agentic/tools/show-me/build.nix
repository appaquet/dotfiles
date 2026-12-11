{ pkgs }:

# Builds show-me's browser bundle from the npm project in this folder. The
# dependencies come from package-lock.json through importNpmLock, which fetches
# each package by the lockfile's integrity hash, so adding or updating a
# dependency needs no hash edit here. Shared by the wrapper and the checks.
let
  inherit (pkgs) lib;

  # Only the files the bundle reads, so editing tests, fixtures or the server
  # does not rebuild it.
  src = lib.fileset.toSource {
    root = ./.;
    fileset = lib.fileset.unions [
      ./package.json
      ./package-lock.json
      (lib.fileset.difference (lib.fileset.unions [
        ./web
        ./includes
        ./shared
      ]) (lib.fileset.fileFilter (file: lib.hasSuffix ".test.ts" file.name) ./.))
    ];
  };

  nodeModules = pkgs.importNpmLock.buildNodeModules {
    npmRoot = lib.fileset.toSource {
      root = ./.;
      fileset = lib.fileset.unions [
        ./package.json
        ./package-lock.json
      ];
    };
    inherit (pkgs) nodejs;
  };

  # Flat assets directory served under /_show-me/. Entries keep stable names;
  # shared code and lazily loaded libraries land in content-hashed chunks beside
  # them. Stylesheets are copied as is, and the reader shell is docs.html, the
  # name the server serves for page requests.
  assets = pkgs.stdenvNoCC.mkDerivation {
    name = "show-me-bundle";
    inherit src;

    nativeBuildInputs = [ pkgs.bun ];

    buildPhase = ''
      runHook preBuild

      ln -s ${nodeModules}/node_modules node_modules
      bun run bundle --outdir "$out"

      runHook postBuild
    '';

    installPhase = ''
      runHook preInstall

      cp web/*.css "$out/"
      cp web/index.html "$out/docs.html"

      runHook postInstall
    '';
  };
in
{
  inherit src nodeModules assets;
}
