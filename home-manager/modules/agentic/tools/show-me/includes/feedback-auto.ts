/**
 * Zero-configuration entry for the shared comment component.
 *
 * A page needs one module tag. This module mounts a single comment instance
 * over the page's text and registers the targets the markup already declares,
 * so no host script is required. Comments are saved by the show-me server under
 * the page's path. The explicit `mountFeedback` API in `feedback.js` stays the
 * way to drive a custom host.
 */

import { artifactPath, artifactRoot, artifactTargets } from "../web/comments/artifact.ts";
import { type FeedbackController, feedbackFrame, mountFeedback } from "../web/comments/feedback.ts";

declare global {
  interface Window {
    /** The controller of the component this entry mounted, for page scripts. */
    showMeFeedback?: FeedbackController;
  }
}

const MOUNTED_ATTRIBUTE = "data-smfb-mounted";

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", start, { once: true });
} else {
  start();
}

/** Mounts the component and publishes its controller as `window.showMeFeedback`. */
async function start(): Promise<void> {
  // Claimed before the stylesheet wait, which defers publishing the controller:
  // a second copy of this entry would otherwise mount a duplicate instance.
  if (feedbackFrame() || document.documentElement.hasAttribute(MOUNTED_ATTRIBUTE) || window.showMeFeedback) return;
  document.documentElement.setAttribute(MOUNTED_ATTRIBUTE, "");

  const source = artifactPath(document);
  const root = artifactRoot(document);

  // The drawer's closed look lives in the stylesheet: a component mounted before
  // that sheet applies paints the drawer in page flow, then slides it away.
  await loadStylesheet();
  const feedback = mountFeedback({ root, artifact: source, title: "Comments" });

  feedback.setTargets(artifactTargets(root, source));
  window.showMeFeedback = feedback;
}


/**
 * Applies the component stylesheet, resolving once it is loaded or has failed.
 *
 * A failure still resolves: the component mounts unstyled rather than not at all.
 */
function loadStylesheet(): Promise<Event> {
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = "/_show-me/feedback.css";
  link.dataset.smfbStylesheet = "";
  document.head.append(link);

  return new Promise((resolve) => {
    link.addEventListener("load", resolve, { once: true });
    link.addEventListener("error", resolve, { once: true });
  });
}
