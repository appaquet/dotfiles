{
  lib,
  rustPlatform,
  fetchFromGitHub,
  apple-sdk,
}:

rustPlatform.buildRustPackage rec {
  pname = "macpow";
  version = "0.3.0";

  # https://github.com/k06a/macpow
  src = fetchFromGitHub {
    owner = "k06a";
    repo = "macpow";
    rev = "v${version}";
    hash = "sha256-OVu3pilND/S5VGRd46XPHNZZdBr+jlLjviStr0BShvg=";
  };

  cargoHash = "sha256-DQeAIJLc3FH05PTkWgNAFoLL6/+taIHh2unOk2XnFTM=";

  buildInputs = [
    apple-sdk
  ];

  # IOReport is a private Apple dylib not in the Nix SDK
  env.RUSTFLAGS = "-L /usr/lib";

  doCheck = false;

  meta = {
    description = "Real-time power consumption TUI for Apple Silicon Macs";
    homepage = "https://github.com/k06a/macpow";
    license = lib.licenses.mit;
    platforms = [ "aarch64-darwin" ];
    mainProgram = "macpow";
  };
}
