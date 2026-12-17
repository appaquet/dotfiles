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
          rev = "0f8d276b99c3d6ad50bd37c919d8ee76f92c5ba9";
          hash = "sha256-FENAl+tb91czTWeCZLfFTG9d2AQuOQp8zDvEZs5VdVs=";
          postFetch = ''
            cp "$out/LICENSE" "$out/skills/security-audit/LICENSE"
          '';
        };
      in
      "${securityAuditSource}/skills/security-audit";
  };
}
