# Shared text feedback

## Context

`feedback.js` and `feedback.css` add section and selected-passage comments to a text-heavy show-me artifact. Use them when the user is reviewing prose and expects the agent to act on their comments. Ordinary explanatory visuals keep their own choice controls and get no feedback UI.

The component owns the selection affordance, the comment popover, and the drawer. It saves comments through the show-me server into the serving root's review comments, which the agent reads and resolves with the `show-me` command (see Address review comments in the skill). It never writes to the artifact's content.

## Instructions

### Add it with one line

The show-me server publishes the assets under its reserved `/_show-me/` namespace, so nothing is copied:

```html
<script type="module" src="/_show-me/feedback-auto.js"></script>
```

That mounts the component over the page's `main` element, or the body when there is none. It loads its own stylesheet, and uses the page path as the comment source. No host script is needed.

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

### Drive it explicitly instead

Use the controller API when the artifact swaps documents without a reload, owns its own comment count or drawer chrome, or needs a callback to return to a commented region:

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

* Comments are saved as the user writes them; the agent reads them with `show-me comments` when asked to address the review. Nothing needs to be pasted.
* The drawer lists only this artifact's comments, grouped as open, outdated, and resolved.
* Copy open writes the open comments as grouped plain text, a fallback for handing a review to an agent that cannot reach the serving root. When the clipboard is unavailable, the component shows the same text in a selectable box. Leave that fallback in place.
* `isPersistent()` returns `false` while the user has typed text that is not saved yet. Warn the user before an in-page navigation when it returns `false`.
