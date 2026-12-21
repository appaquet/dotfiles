{
  lib,
  pkgs,
  ...
}:

{
  nixantic = {
    versionControl.mode = lib.mkDefault "jj";
    sourceRoots = [ ./instructions ];

    instructions = {
      postProcess = true;
      harnesses = {
        claude.rules.output = "files";
        opencode.rules.output = "files";
        pi = {
          rules.output = "merge-main";
          agents = "tintinweb";
          tasks = "none";
          questions = "rpiv-ask-user-question";
        };
      };
    };

    sources.harnesses.skills."security-audit".directory =
      let
        securityAuditSource = pkgs.fetchFromGitHub {
          owner = "cloudflare";
          repo = "security-audit-skill";
          rev = "ff8913ca900023b4b50b7d0db54fb9c321d7d29f";
          # fetchFromGitHub hashes the unpacked output after postFetch, so the hash below is not
          # the plain tarball hash: resolve a new pin by building this fetchFromGitHub with this
          # same postFetch and a dummy hash (never a bare fetchFromGitHub), and take the `got:`.
          hash = "sha256-lqKRFNlR5adaS2a/1fZWNtYD7Hrq1xpMie1mt+y4myU=";
          postFetch = ''
            cp "$out/LICENSE" "$out/skills/security-audit/LICENSE"
          '';
        };
      in
      "${securityAuditSource}/skills/security-audit";
  };
}
