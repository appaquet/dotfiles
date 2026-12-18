import { artifactPath, artifactRoot, artifactTargets } from "../comments/artifact.ts";
import { FRAME_FEEDBACK_HOST, type FeedbackController, type FeedbackFrame, type FeedbackOptions } from "../comments/feedback.ts";

/** Connect a reader-owned iframe to shell feedback and navigation for the lifetime of its HTML view. */
export function watchArtifactFrame(
  frame: FeedbackFrame,
  path: string,
  feedback: FeedbackController,
  signal: AbortSignal,
  followLink: (event: MouseEvent, document: Document) => void,
): void {
  let bound: { document: Document; listeners: AbortController; detach?: () => void } | null = null;

  function clear() {
    bound?.listeners.abort();
    bound?.detach?.();
    bound = null;
  }

  function bind(document: Document) {
    if (signal.aborted || document !== frame.contentDocument || document.location.origin !== location.origin) return null;
    if (bound?.document === document) return bound;
    clear();

    const listeners = new AbortController();
    document.addEventListener("click", (event) => followLink(event, document), { signal: listeners.signal });
    document.defaultView?.addEventListener("pagehide", clear, { once: true, signal: listeners.signal });
    return (bound = { document, listeners });
  }

  // An explicit module can mount before `load`. Its targets take precedence over discovery.
  frame[FRAME_FEEDBACK_HOST] = (document, options) => {
    const binding = bind(document);
    if (!binding || document.location.pathname !== path) return;
    binding.detach?.();
    const source = options.artifact ?? artifactPath(document);
    const detach = feedback.attachFrame({
      frame,
      document,
      root: customRoot(options, document),
      artifactPath: source,
      onNavigate: options.onNavigate,
      onCountChange: options.onCountChange,
    });
    binding.detach = detach;
    return artifactController(feedback, source, () => bound === binding && binding.detach === detach, () => {
      binding.detach = undefined;
      detach();
    });
  };

  frame.addEventListener("load", () => {
    const loaded = frame.contentDocument;
    const binding = loaded && bind(loaded);
    if (!binding) {
      clear();
      return;
    }
    const { document } = binding;
    if (document.location.pathname !== path) return;
    if (!binding.detach) {
      const root = artifactRoot(document);
      const source = artifactPath(document);
      binding.detach = feedback.attachFrame({ frame, document, root: () => root, artifactPath: source });
      feedback.setTargets(artifactTargets(root, source));
    }
    scrollToFrameHash(document, feedback);
  }, { signal });

  signal.addEventListener("abort", () => {
    clear();
    delete frame[FRAME_FEEDBACK_HOST];
  }, { once: true });
}

function customRoot(options: FeedbackOptions, document: Document): () => Element | null | undefined {
  const { root } = options;
  return typeof root === "function" ? root : () => root ?? artifactRoot(document);
}

/** Route the artifact API to the current frame's targets, while the shell owns storage and drawer scope. */
function artifactController(
  feedback: FeedbackController,
  path: string,
  active: () => boolean,
  detach: () => void,
): FeedbackController {
  const duringView = <Args extends unknown[]>(fn: (...args: Args) => void) => (...args: Args) => {
    if (active()) fn(...args);
  };
  return {
    ...feedback,
    registerTarget: (target) => active() ? feedback.registerTarget(target) : () => {},
    unregisterTarget: duringView(feedback.unregisterTarget),
    setTargets: duringView(feedback.setTargets),
    targetElement: (id) => active() ? feedback.targetElement(id) : null,
    getComments: () => active() ? feedback.getComments({ kind: "artifact", path }) : [],
    openSectionComment: duringView(feedback.openSectionComment),
    openComment: duringView(feedback.openComment),
    offerComment: duringView(feedback.offerComment),
    dismissOffer: duringView(feedback.dismissOffer),
    setFileSource: () => {},
    openDrawer: duringView(feedback.openDrawer),
    closeDrawer: duringView(feedback.closeDrawer),
    refresh: async () => { if (active()) await feedback.refresh(); },
    destroy: duringView(detach),
  };
}

function scrollToFrameHash(document: Document, feedback: FeedbackController): void {
  if (!document.location.hash) return;

  let id: string;
  try {
    id = decodeURIComponent(document.location.hash.slice(1));
  } catch {
    return;
  }
  if (!document.getElementById(id)) feedback.targetElement(id)?.scrollIntoView({ block: "start" });
}
