{
  nixantic.sources.harnesses.instructions."pi-workflows" =
    { scope }:
    {
      harnesses = [ "pi" ];
      role = "rule";
      heading = "Pi workflow capabilities";
      content = ''
        Default to `codemode` for any multi-step work, even a few file reads.
        Chain dependent calls in one script and reuse each result for the next
        (read a file, then edit it by anchor), running independent calls
        together and branching on success instead of making a round-trip per
        step. Filter, count and aggregate inside the script and return only
        the summary, so raw tool output stays out of context. Use tools
        directly only for a true one-off or when the next step needs your
        judgment on the result first.

        Interactive lead, in both modes:
        * Use `${scope.harness.tools.agentLaunch}` to launch and resume sub-agents in the background, even when your next step depends on the result. Steer a running agent with `${scope.harness.tools.agentSteer}`.
        * Continue independent work. When none remains, briefly report what's pending and end your turn so AP and Herdr can reach you. Don't poll, sleep or use `wait: true`.
        * Pi notifies you automatically. On completion, retrieve the agent's report with `${scope.harness.tools.agentResult}`. Check for newer instructions and continue only the work the results unblock. Pending or failed assignments aren't complete.
        * Do not pass `max_turns` when launching a sub-agent. Only set `max_turns` when AP explicitly requests a turn limit.
      '';
    };
}
