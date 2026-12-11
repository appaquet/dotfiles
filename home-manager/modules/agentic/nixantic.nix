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
          tasks = "tintinweb";
          questions = "rpiv-ask-user-question";
        };
      };
    };

    sources.harnesses.skills."security-audit".directory =
      let
        securityAuditSource = pkgs.fetchFromGitHub {
          owner = "cloudflare";
          repo = "security-audit-skill";
          rev = "b76cf16b6b6b9d386f37ca15dbc8b4d292c9a7f6";
          hash = "sha256-aruBfxcPaPqbQvc4b80a+5+ZWjoXQpQSZVLpSP8vQ3E=";
          postFetch = ''
            cp "$out/LICENSE" "$out/skills/security-audit/LICENSE"
          '';
        };
      in
      "${securityAuditSource}/skills/security-audit";
  };
}
