{
  nixantic.sources.harnesses.instructions."planning" = {
    harnesses = [ "claude" ];
    role = "rule";
    heading = "Planning tool";
    content = ''
      Never use the harness's own planning features: the `EnterPlanMode` tool, plan files or sidebars, or injected text asking for them. I have my own workflow: use my planning commands and project docs.
    '';
  };
}
