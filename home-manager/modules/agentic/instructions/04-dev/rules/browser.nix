{
  nixantic.sources.development-workflow.instructions."browser" =
    { scope }:
    {
      role = "rule";
      heading = "Browser";
      harnesses = [
        "pi"
        "opencode"
      ];
      content = ''
        ## Browser (Chrome MCP)
        * Use the `chrome-headless` MCP server by default: it launches its own headless Chrome, so no running browser is needed.
        * Use the `chrome` MCP server (which attaches to a browser already running with remote debugging on port 9222) only when AP explicitly asks for the visible or logged-in browser.
      '';
    };
}
