# HTML review feedback

## Context

The show-me reader adds a shared Comments drawer to framed HTML without any script in the artifact. Use comment targets for written feedback and choice buttons when the mock asks the user to pick an alternative. Both save ordinary review comments. For slide feedback, use the deck template and follow `slides.md`.

## Instructions

### Enable feedback outside the reader

If the artifact must also work as a bare page (`?raw=1`), add the show-me include. It loads its stylesheet and mounts a drawer on the bare page, not a second drawer in the reader.

```html
<script type="module" src="/_show-me/feedback-auto.js"></script>
```

The reader and the include use the artifact's path and annotate its `main` element (or `body` when there is no `main`).

### Mark the sections (optional)

Add `data-target-id` to each region the user may comment on, plus `data-target-label` when the id is not readable:

```html
<section data-target-id="rollout" data-target-label="Rollout plan">
  <h2>Rollout plan</h2>
</section>
```

* The label falls back to the region's first heading, then to the id. Choose ids that survive content edits, because stored comments keep them.
* Selecting text inside a marked region comments on that passage; selecting the region's heading comments on the region itself, with the heading as the quote.
* Without marked regions the whole page is one target, which suits a short artifact. Prose outside every marked region cannot be commented on.
* Set `data-smfb-artifact` on `<body>` when sibling pages belong to one review and should share one comment source. Add `data-smfb-root` to narrow the annotatable text to one element instead of `main` or the body.

### Add choices to a mock

Put the question in `data-smfb-question-label` and give its `data-smfb-question` a stable ID unique on the page. Give it at least two option regions, each with a unique `data-target-id` and a readable `data-target-label`. Put a native `type="button"` with `data-smfb-choice` and `disabled` inside each option region. Use distinct option IDs within a question; question and option IDs start with an ASCII letter or digit and may also contain `-` and `_`.

```html
<main>
  <section data-smfb-question="navigation" data-smfb-question-label="Which navigation works better?">
    <h2>Which navigation works better?</h2>
    <article data-target-id="navigation-a" data-target-label="Expanded navigation">
      <h3>A · Expanded navigation</h3>
      <p>Keep the destination names visible beside their icons.</p>
      <button type="button" data-smfb-choice="A" disabled>Choose A</button>
    </article>
    <article data-target-id="navigation-b" data-target-label="Compact navigation">
      <h3>B · Compact navigation</h3>
      <p>Show icons first, with labels in a menu.</p>
      <button type="button" data-smfb-choice="B" disabled>Choose B</button>
    </article>
  </section>
</main>
```

* Keep option text selectable so the user can comment on any option without choosing it. Only the choice buttons submit a pick; leave the mock's other controls unmarked. The shared controller enables the buttons and displays the saved selection. Do not add custom save code.
* A pick is one open comment on the question, such as “I choose B — Compact navigation”. Switching updates that comment and leaves written notes alone. Delete the comment in the drawer to withdraw the pick. Resolved picks remain in history without selecting an option.
* Keep IDs stable across edits. Use a new question ID for a different question, rather than reusing an old one for a different decision.

### Drive it explicitly instead

Use the controller API when the artifact swaps documents without a reload, owns its own comment count or drawer chrome, or needs a callback to return to a commented region. Link `/_show-me/feedback.css` when mounting the controller yourself:

```js
import { mountFeedback } from "/_show-me/feedback.js";

const feedback = mountFeedback({
  root: document.querySelector("main"),
  artifact: "release-notes",
  title: "Comments",
  onNavigate: ({ targetId }) => scrollToTarget(targetId),
});

feedback.setTargets([{ id, label, sourceId, sourceLabel, element }]);
```

The controller exposes `registerTarget`, `unregisterTarget`, `setTargets`, `getComments`, `openSectionComment(targetId, anchor?)`, `openDrawer`, `closeDrawer`, `refresh`, `isPersistent`, and `destroy`. `onNavigate` receives `{ sourceId, targetId, target }` when the user clicks a comment in the drawer.

### Comment handoff

* The reader can show Current file or All files. A bare artifact's drawer is scoped to that artifact. Both group comments as open, outdated and resolved. Reopen a bare page's drawer to pick up comments changed elsewhere.
* Copy open writes the open comments as grouped plain text, a fallback for handing a review to an agent that cannot reach the serving root. When the clipboard is unavailable, the component shows the same text in a selectable box. Leave that fallback in place.
* `isPersistent()` returns `false` while the user has typed text that is not saved yet. Warn the user before an in-page navigation when it returns `false`.
