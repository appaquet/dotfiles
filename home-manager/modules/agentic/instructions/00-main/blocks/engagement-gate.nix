{
  nixantic.sources.main.blocks."engagement-gate" =
    { scope }:
    let
      signal = "🚀 Engage thrusters";
    in
    {
      heading = "Engagement Gate";

      content = ''
        Lead agent: wait for my `${signal}` before starting or delegating implementation. You may remind me of the signal, but never request it through the question tool.
        Sub-agents proceed within their assignment without a separate engagement signal. Neither engagement nor delegation replaces any other required approval.
      '';

      inherit signal;

      gate = ''
        **STOP**: Await for engagement signal `${signal}` before proceeding. Do not ask the user for this signal or approval through a question tool. The user will engage the gate when ready.
      '';

      release = ''
        Proceed: ${signal}
      '';
    };
}
