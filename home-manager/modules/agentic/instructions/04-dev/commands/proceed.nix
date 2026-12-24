{
  nixantic.sources.development-workflow.commands."proceed" =
    { scope }:
    {
      description = "Carry out the current proposal";

      arguments = [ { label = "Context"; } ];

      content = ''
        Goal: carry out the current proposal within the scope I requested.

        ## Instructions

        1. Break down the work and track it as you go

        2. Execute tasks one by one

        3. Debrief me, following ${scope.blocks."user-briefing".reference}
      '';
    };
}
