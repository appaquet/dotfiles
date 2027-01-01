{
  nixantic.sources.frontend.skills."frontend" = {
    kind = "directory";
    main =
      { scope }:
      {
        description = "Process and validation rules for frontend UI planning and development. Use when planning UI behavior or acceptance criteria, or creating or modifying UI: HTML, CSS, JS/TS, React, Next.js, templates, components, styles, including one-line spacing or color fixes.";
        content = ''
          # Frontend

          Judge UI by how it renders, not by reading code. Every change affecting rendered UI is validated in the browser via the Chrome MCP server before it is considered done. Use its browser capabilities (navigate, screenshot, snapshot, evaluate JS, console, network, resize); do not rely on fixed tool names

          ## UI copy
          * Write UI text for the operator's task: needed state, values, useful actions, blocking reasons, and the consequences of irreversible actions.
          * Do not narrate internal architecture, topology, component ownership, or implementation limits, or restate information the view already conveys. If a limit blocks an action, state the blocking reason or next step.
          * Define frontend acceptance criteria as observable behavior, not explanatory copy proving compliance. Satisfy a constraint against implying something by removing the implication, never by adding text that denies it.

          ## Workflow
          ### 1. Establish the visual target when a design is provided
          * Treat a design AP selects or supplies as the target for the requested scope unless AP offers it as inspiration only. Resolve conflicting versions against AP's latest decisions. Record the exact artifact, variant and relevant states with the acceptance criteria.
          * Inspect the rendered target before implementation. Exercise interactive mocks, including transitions between states. When delegating, pass the exact target and request paired screenshots for review.

          ### 2. Capture the baseline and make the change
          * For an existing view, open the project URL (start the dev server if needed) and screenshot the affected area. Use this baseline to measure improvements and catch regressions. Match it only where the UI should stay the same.
          * Inspect computed padding, margin, gap, font size, line height and colors via in-page JS.
          * Follow the existing design system: tokens, CSS variables, component patterns, spacing scale. No ad-hoc values where the design already has a scale

          ### 3. Validate (MUST, loop until match)
          After every change, and again before declaring done:
          1. Re-navigate the page and wait until settled. Never act on stale DOM or refs
          2. Structural: page snapshot (correct structure), console messages (no new errors or warnings), network requests (no failed loads)
          3. Visual: always capture screenshots of the rendered result, even for a one-line fix. Compare unchanged areas to the baseline. When a design is provided, compare the result side by side with the rendered target. Match content widths and interaction states, use comparable data and exercise the same transitions in interactive views.
          4. List discrepancies in hierarchy, spacing, alignment, typography, color, controls, focus treatment, overflow and clipping. Fix unintended differences and repeat from step 1.

          Before accepting delegated UI work, the lead inspects the paired screenshots. Tests, measurements and before/after screenshots alone cannot establish a design match.

          ### 4. Quality floor (at completion)
          * Responsive: resize the viewport to mobile (~375px), tablet (~768px), desktop. Screenshot and check each
          * Affected states render: hover, focus, loading, empty, error. Keyboard focus visible
          * No text overflow or clipping, no unexpected horizontal scroll
          * Reduced motion: `prefers-reduced-motion` disables or reduces animations when set
          * Copy: review added or changed text in the rendered view against the UI-copy guidance; each string must give the operator a needed fact or action.

          ### 5. Show the finished work
          Save representative final screenshots without sensitive data. In the debrief, prefer using ${
            scope.skills."show-me".reference
          } to serve them and link directly to the images on the internal server. If serving them isn't possible or safe, give me the local file paths instead.

          ## Pitfalls
          * Screenshot elements for detail, full page for layout context
          * Element-scoped and section-scoped selectors can cancel each other on padding/margin between sections (`.cta` vs `.section`): check specificity before assuming a rule applies
          * Generated-UI tells to check against when the design is free on an axis: uniform border-radius and soft shadow on every card, ALL-CAPS eyebrow labels above headings, `→` appended to link or button text, numbered 01/02/03 markers on non-sequential content, scattered fade-and-slide-up section entrances, cream+terracotta or near-black+acid-green palettes by default
          * Motion: one orchestrated moment beats scattered effects; motion should answer a user action

          ## Out of scope
          * New-UI design (aesthetics), accessibility and performance audits (WCAG, Lighthouse), framework-specific rules
        '';
      };
    files = { };
  };
}
