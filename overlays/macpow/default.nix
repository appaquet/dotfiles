{
  lib,
  rustPlatform,
  fetchFromGitHub,
  apple-sdk,
}:

rustPlatform.buildRustPackage rec {
  pname = "macpow";
  version = "0.1.21";

  # https://github.com/k06a/macpow
  src = fetchFromGitHub {
    owner = "k06a";
    repo = "macpow";
    rev = "v${version}";
    hash = "sha256-ZQxwqp9wepBENPjjmr8SCstSM/9Vsrf0sfAEXGCOhFs=";
  };

  cargoHash = "sha256-oaohbusMXcvGlxXpxCJgvf9b9z6ES5qMCajh9niXSmc=";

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
