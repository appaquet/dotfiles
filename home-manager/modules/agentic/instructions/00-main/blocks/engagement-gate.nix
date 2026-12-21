{
  nixantic.sources.main.blocks."engagement-gate" =
    { scope }:
    let
      signal = "🚀 Engage thrusters";
    in
    {
      heading = "Engagement Gate";

      content = ''
        Lead agent: wait for my `${signal}` before starting or delegating implementation. You may tell me engagement is required, but never use a tool to request it.
        Sub-agents proceed within their assignment without a separate engagement signal. Neither engagement nor delegation replaces any other required approval.
      '';

      inherit signal;

      gate = ''
        **STOP**: Wait for my `${signal}`. Do not use tools to seek approval to proceed.
      '';

      release = ''
        Proceed: ${signal}
      '';
    };
}
