{
  nixantic.sources.context-management.skills."show-me" = {
    kind = "directory";
    main = { scope }: {
      description = "Use when a decision depends on comparing visual alternatives or the user explicitly asks to show, visualize, explain visually, mock, or design something, asks to create or revise slides, a deck, or a presentation, asks to start, restart or reuse a show-me server, or asks to address show-me review comments.";
      asCommand = {
        opencode = true;
      };
      arguments = [ { label = "request"; } ];
      content = ''
        # Show Me

        Create and serve a visual HTML artifact, manage a show-me server without creating an artifact, or address the review comments the user left through show-me.

        Resolve supporting files next to the installed `show-me` skill's `SKILL.md`, not relative to the working directory or command file.

        ## Boundaries

        * Use this skill for visual decisions covered by ${
          scope.blocks."clarification-procedure".reference
        }, explicit visual requests, frontend screenshot handoffs, direct skill invocation, server requests, or show-me review handback.
        * Do not include unrequested secrets or sensitive repository content.
        * Run `show-me-serve` in a herdr-core terminal through `hc`, never as a harness background job, shell `&`, or another unmanaged process. Load ${
          scope.skills."herdr-core".reference
        } before using `hc`.
        * If `hc` is missing, its core is unreachable, or the user declines it, do not start the server another way: report the blocker and leave the artifact unserved.
        * `show-me-serve` serves the root on all interfaces with no authentication. It opens an anonymous cloudflared quick tunnel only when `--public` is passed, and that tunnel's random `trycloudflare.com` hostname is then the only access control.
        * Use headless Chrome for validation. Never open a visible browser unless the user explicitly requests it.

        ## Route the request

        * Serve privately by default. Pass `--public` only when the user asks to make the artifact public or share the link, and drop it again when the user asks to stop sharing.
        * For a visual artifact request (including an explicit request to create or revise slides, a deck, or a presentation), select the serving root, create the artifact, ensure that root has a live show-me server, and return its URL.
        * To collect a visual decision, serve an HTML comparison and follow Collect a visual decision below.
        * For a server-only request such as `start a show me server`, select the serving root, skip artifact creation, start or reuse its server, and return its root URL.
        * For a request to address a review, follow Address review comments; no server is needed.

        ## Select the serving root

        * Prefer the canonical target of `proj/` when it exists.
        * Otherwise use the canonical target of `proj-adhoc/` when it exists.
        * Otherwise create and remember a dedicated directory under `/tmp/`. Name it with the current UTC timestamp, for example `show-me-20260924-184529`; use `mktemp -d` when a timestamp cannot be determined.
        * Canonicalize the root before comparing it with a remembered server root.

        ## Create a visual artifact

        Use this section only for artifact requests and visual decisions.

        * Load ${
          scope.skills."frontend".reference
        } before creating or editing HTML. For artifacts other than UI mocks, use the validation rules below instead of the frontend browser workflow.
        * For a deck, read `slides.md` before authoring and follow it for both new decks and revisions.
        * For follow-up changes to the same visual, update its existing HTML file in place and keep its filename instead of creating versioned copies. Create a new file only for a distinct artifact or an explicitly requested separate version or filename.
        * Use the user's filename when supplied. Otherwise choose a concise descriptive kebab-case `.html` filename.
        * Keep the artifact inside the selected root. Reject path traversal or an absolute destination outside that root.
        * For a new non-deck artifact, start from `template.html` in this skill's directory. Preserve its document structure, pinned dependency notes, focus treatment, and reduced-motion guard; drop every unused dependency and sample section.
        * Treat the template's dark expressive theme as a high-quality fallback, not a mandatory layout. Establish a visual thesis suited to the subject, then adapt the accent palette, composition, and content-specific components instead of mechanically filling placeholder sections.
        * Use hierarchy, depth, and restrained semantic color to explain relationships, status, or emphasis. Avoid a generic grayscale document or a repetitive grid of interchangeable cards when a diagram, timeline, comparison, annotated system view, or focused data display communicates better.
        * Add lightweight interaction when it materially improves understanding or exploration, such as filters, toggles, expandable detail, hover or focus inspection, or controlled animation. Keep the artifact useful without interaction; make controls keyboard-operable, show the current state, and provide a predictable initial or reset state.
        * When adding page-level controls for variations, filters, or display modes, prefer a compact sticky control area so controls and their selected state remain visible and usable while scrolling. Adapt its placement and size to the viewport without obscuring content or keyboard focus.
        * Use a further pinned CDN dependency only when it materially improves the requested result.
        * When the user gives explicit design direction, replace or remove the template defaults instead of layering around them.

        * Use semantic markup, responsive layout, keyboard-accessible interaction, visible focus, adequate contrast, and reduced-motion handling.
        * The reader provides one comments drawer for framed HTML without an include. Read `feedback.md` for named targets and bare-page feedback; for slide-by-slide feedback, keep the hooks described in `slides.md`.

        ## Collect a visual decision

        * Read `feedback.md` and use its choice buttons and commentable regions for every alternative. Keep choice buttons separate from controls that demonstrate the mock. Do not add choice buttons to an explanation-only visual.
        * Link to the mock in the reader. Tell the user to use the buttons to save a pick, and to select text in any option to leave a note without choosing it. On handback, follow Address review comments below.

        ## Show a diagram

        * Use Mermaid for a diagram: one fenced block in a Markdown document, or a `pre.mermaid` block plus the one-line include in an artifact.
        * Read `diagrams.md` in this skill's directory before writing diagram source. It owns the two recipes, the diagram types, and the syntax rules that break Mermaid.
        * A standalone diagram request is served fastest by a Markdown document whose body is one fence, because the reader adds the document tree and comments around it.

        ## Browse the served root

        * The server picks the mode from the URL and the request: `/` and directory URLs are generated indexes, a browser opening any file URL gets the reader (a viewer for that file type, a left-hand tree of every file, and review comments on any file), and `?raw=1` or any non-page request such as `curl` gets the file unchanged.
        * To show the user what changed in a repository, serve the repository root: the reader's tree then marks the changed files.
        * Open the reader by linking the file's real URL. There is no mode switch, manifest, or preparation step.
        * Read `docs-viewer.md` in this skill's directory for viewer modes and link handling.

        ## Address review comments

        * Comments the user leaves in the reader or through an artifact's feedback include are saved in the serving root, under the git-ignored `.show-me.local/`, and survive server restarts. Read and resolve them only with the `show-me` command; it works with no server running.
        * When the user hands back a review or mock, run `show-me comments` from the directory holding `proj/` or `proj-adhoc/`, or pass `--root <serving root>`. It lists open comments by file, each with its id, its target (section, `path:start-end` lines, or whole file), the quoted text and the comment.
        * An `[outdated]` comment's quote is gone from its file: find what it referred to before acting, or ask the user when it can no longer be located.
        * Address picks and written notes as ordinary review comments, then resolve each addressed item with `show-me resolve <id> --note "<text>"`, the note saying in one line what was done or why nothing was. Leave a comment open and ask the user when it needs their decision.
        * When iterating, update the mock in place and send the same link to the revised mock. The reader updates the open file and review comments automatically.
        * `--all` adds resolved comments with their notes; `--json` prints the records with an `outdated` field (`null` when it cannot be judged).
        * Text the user pastes from the drawer's Copy open action is a fallback for reviewing away from the agent. It carries no ids: address it the same way, then resolve the matching comments from `show-me comments`.

        ## Commit project artifacts

        * For artifact requests using a committed `proj/`, if the artifact's canonical path belongs to the same repository as the symlink, commit new artifacts and follow-up edits in the existing `private: proj - <project-name>` change/commit containing that symlink, not in the implementation change.
        * Follow ${
          scope.skills."version-control".reference
        } for repository operations. Inspect the target change and move only the artifact paths. If the symlink change is missing, ambiguous, immutable, or cannot be safely updated under those rules, leave the artifact changes uncommitted and report the blocker instead of creating a substitute commit or rewriting unrelated work.
        * Keep artifacts in separate repositories, `proj-adhoc/`, or temporary serving directories uncommitted. Do not relocate an artifact in a separate repository or commit it there. When reporting status details, explain that it cannot join the symlink commit.

        ## Manage a show-me server

        Use this section independently for a server-only request or after creating an artifact.

        ### Reuse a live server

        * The server is the live herdr-core terminal running `show-me-serve` for that root, so find it through herdr-core terminal state rather than a remembered job handle. That state carries the URL the server serves, so a later session recovers the URL without scrolling the screen.
        * Reuse it only while that URL answers a bounded probe; otherwise start a new one rather than adopting a server started outside `hc` or taking over a terminal you did not start.
        * Remember the canonical root, the terminal, whether it was started with `--public`, and the URLs it printed, for servers started in the current session.
        * The mode is fixed at start: changing public mode needs a new server. Restart it as described in Restart a server so the internal URL keeps its port; the public URL always changes.

        ### Start a server

        * Start `show-me-serve` as a herdr-core terminal based at the canonical root, with `--public` when the user asked for a public link. Keep one server per root.
        * Keep that terminal in your own space, since ${
          scope.skills."herdr-app".reference
        } says how a terminal joins one: Herdr then shows a link to the server and the person can watch the shell, while a hidden terminal gives neither.
        * Keep that terminal running after this session only when the user asks for that; otherwise let it end with the session. Stop and remove it through `hc` when the user asks, or when switching public mode.
        * On a fresh start, the command picks a free port: pass `--port` only when restarting a server, and never start a server another way.
        * The internal URL appears only once the port accepts connections, so a fresh start needs no probe: read the terminal once for the URL, or for the failure output to report when none appears.
        * The public tunnel URL appears a few seconds later and is reported as printed, not verified: read the terminal again before concluding failure.

        ### Restart a server

        * When the user asks to restart a server, or a restart is needed to switch public mode, keep its port so open pages and shared internal links keep working: take the port from its internal URL or its `show-me.<port>` terminal label, stop and remove that terminal through `hc`, then start a new one at the same root with `--port <port>` and the same public mode unless the user asked to change it.
        * If that start reports the port in use, start without `--port` and tell the user the internal URL changed.

        ## Validate the served artifact

        * For UI mocks, run the frontend browser workflow before presenting each revision. Exercise the affected flows and carry earlier decisions through all samples, previews and replays. Make clear which version represents the selected design.
        * For other artifacts, validate only on explicit request and when a browser tool is available. Check console errors, failed requests and horizontal overflow. Recheck clipping and unexpected scroll at ~375px.

        ## Return the URLs

        * Use the internal `http://<host>.n3x.net:<port>/` base URL, which works from the user's own devices.
        * Also use the public `https://<random>.trycloudflare.com/` base URL only when the server was started with `--public`. It changes on every start and is not reachable from devices whose DNS blocks `trycloudflare.com`.
        * A server-only request returns the root URL. An artifact request appends its path relative to the serving root, percent-encoding each path segment.
        * For a deck, append `?raw=1` to the file URL to open it outside the reader. On successful deck delivery with no request for public sharing or extra output, return only the internal deck URL: no review link, outline, notes, timing, or server details.
        * Otherwise report the terminal so the person can watch the server, and that stopping that terminal stops the server. Never report a localhost URL.
      '';
    };
    files = {
      "template.html" = {
        kind = "md";
        content = builtins.readFile ./show-me.template.html;
      };
      "docs-viewer.md" = {
        kind = "md";
        content = builtins.readFile ./show-me.docs.md;
      };
      "feedback.md" = {
        kind = "md";
        content = builtins.readFile ./show-me.feedback.md;
      };
      "diagrams.md" = {
        kind = "md";
        content = builtins.readFile ./show-me.diagrams.md;
      };
      "slides.md" = {
        kind = "md";
        content = builtins.readFile ./show-me.slides.md;
      };
      "slides.html" = {
        kind = "md";
        content = builtins.readFile ./show-me.slides.html;
      };
    };
  };
}
