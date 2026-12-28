{ pkgs, ... }:

let
  mcp-npx = import ./mcp-npx.nix { inherit pkgs; };
  mcp-chrome-headless = import ./chrome-devtools.nix { inherit pkgs mcp-npx; };
  vcsContext = import ./vcs-context.nix { inherit pkgs; };
  docsRootLib = import ./docs-root.nix { inherit pkgs; };
  agentic-proj-docs = import ./proj-docs.nix { inherit pkgs docsRootLib; };
  agentic-proj-create-adhoc = import ./proj-create-adhoc.nix { inherit pkgs; };
  agentic-proj-create = import ./proj-create.nix { inherit pkgs docsRootLib; };
  pi-session-query = import ./pi-session-query.nix { inherit pkgs; };
  showMeServe = import ./show-me/show-me-serve.nix { inherit pkgs; };
  showMe = import ./show-me/show-me.nix { inherit pkgs; };
in
{
  home.packages = [
    mcp-npx
    mcp-chrome-headless
    vcsContext
    agentic-proj-docs
    agentic-proj-create-adhoc
    agentic-proj-create
    pi-session-query
    showMeServe
    showMe
  ];
}
