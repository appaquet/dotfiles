import { type FeedbackTarget, pagePath } from "./feedback.ts";

const HEADING_SELECTOR = "h1, h2, h3, h4, h5, h6";

/** Select the annotatable part of an HTML artifact without modifying its markup. */
export function artifactRoot(document: Document): HTMLElement {
  return document.querySelector<HTMLElement>("[data-smfb-root]") ?? document.querySelector("main") ?? document.body;
}

/** Bare and framed views use the same identity, including an authored shared identity. */
export function artifactPath(document: Document): string {
  return document.body.dataset.smfbArtifact?.trim() || pagePath(document.location.pathname);
}

/** Use the authored targets, or treat the entire annotatable region as a single target. */
export function artifactTargets(root: Element, path: string): FeedbackTarget[] {
  const sourceLabel = root.ownerDocument.title.trim() || path;
  const seen = new Set<string>();
  const targets: FeedbackTarget[] = [];

  for (const element of [root, ...root.querySelectorAll("[data-target-id]")]) {
    const id = element.getAttribute("data-target-id")?.trim();
    if (!id || seen.has(id)) continue;

    seen.add(id);
    targets.push({ id, label: regionLabel(element, id), sourceLabel, element });
  }

  return targets.length > 0 ? targets : [{ id: path, label: sourceLabel, sourceLabel, element: root }];
}

function regionLabel(element: Element, targetId: string): string {
  const authored = element.getAttribute("data-target-label")?.trim();
  if (authored) return authored;

  const heading = element.matches(HEADING_SELECTOR) ? element : element.querySelector(HEADING_SELECTOR);
  return heading?.textContent.trim() || targetId;
}
