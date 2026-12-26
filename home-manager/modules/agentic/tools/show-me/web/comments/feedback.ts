/**
 * Shared comment component for show-me artifacts and the docs reader.
 *
 * A host mounts one instance over an annotatable text root and registers the
 * targets a comment may belong to: a section, any authored text region, or a
 * line view of a text file. The component owns selection capture, the comment
 * popover and the drawer, and saves comments through the show-me server.
 * HTML artifacts can also declare choice buttons that save section comments.
 */

import type { CommentIdentity, CommentSource, CommentTarget, JudgedComment, NewReviewComment, ReviewComment } from "../../shared/comments.ts";
import { formatHandback, formatLineRange } from "../../shared/handback.ts";
import { isOutdated } from "../../shared/outdated.ts";
import { requireElement } from "../dom.ts";
import { type CommentBackend, type CommentChange, serverBackend } from "./backend.ts";
import { choiceElement, choiceNavigationId, type ChoiceOption, type ChoiceQuestion, choiceState, mountChoices, persistChoice } from "./choices.ts";

/** A text region a comment may belong to, as a host registers it. */
export type FeedbackTarget = {
  id: string;
  label?: string;
  /** Root-relative path of the file the region belongs to; artifacts always use their own path. */
  sourceId?: string;
  sourceLabel?: string;
  element?: Element | null;
  /**
   * Makes the region a line view: maps a selection endpoint to its 1-based line,
   * so a selected passage becomes a comment on those lines.
   */
  lineOf?: ((node: Node, offset: number) => number | null) | null;
};

/** Where a comment's place link leads: the file, the section id (empty when none) and the target. */
export type FeedbackPlace = { sourceId: string; sourceKind?: CommentSource["kind"]; targetId: string; target: CommentTarget };

/** What a comment is about before AP writes it: everything but the text. */
export type CommentDraft = Omit<NewReviewComment, "body">;

/** Options of `mountFeedback`; every field has a default. */
export type FeedbackOptions = {
  root?: Element | null | (() => Element | null);
  title?: string;
  /**
   * `artifact` (default): comments belong to the page at `artifact` and the drawer lists
   * only those. `doc`: comments belong to the file each target names and the drawer lists
   * the whole review by default, as the reader does.
   */
  sourceKind?: CommentSource["kind"];
  /** Root-relative path an artifact's comments are stored under; defaults to the page path. */
  artifact?: string;
  onCountChange?: ((count: number) => void) | null;
  onCommentsChange?: (comments: readonly ReviewComment[]) => void;
  onNavigate?: ((place: FeedbackPlace) => void) | null;
  backend?: CommentBackend;
  container?: Element;
};

/** The controller `mountFeedback` returns to its host. */
export type FeedbackController = ReturnType<typeof createFeedback>;

type FrameContent = {
  frame: HTMLIFrameElement;
  document: Document;
  root: () => Element | null | undefined;
  artifactPath: string;
  onNavigate?: FeedbackOptions["onNavigate"];
  onCountChange?: FeedbackOptions["onCountChange"];
};

/** A frame created by the reader can route an explicit mount to the shell's controller. */
export const FRAME_FEEDBACK_HOST = Symbol.for("show-me.frame-feedback");
export type FeedbackFrame = HTMLIFrameElement & {
  [FRAME_FEEDBACK_HOST]?: (document: Document, options: FeedbackOptions) => FeedbackController | undefined;
};

/** The drawer's sections: open comments, open ones whose quote is gone, and resolved ones. */
export type CommentGroups = { open: ReviewComment[]; outdated: ReviewComment[]; resolved: ReviewComment[] };

/** Which file records the drawer shows. A reader without a loaded file has no current-file records. */
type CommentScope =
  | { kind: "all" }
  | { kind: "current"; source: CommentSource | null; artifactPath?: string }
  | { kind: "artifact"; path: string };

/** A registered target with its defaults filled in. */
type ResolvedTarget = {
  id: string;
  label: string;
  sourceId: string;
  sourceLabel: string;
  element: Element | null;
  lineOf: FeedbackTarget["lineOf"];
};

/**
 * A comment being written. `selection` comes from selected text and goes away with
 * it; `offer` is a host's proposal (a picked line) and stays until replaced.
 */
type Pending = CommentDraft & { anchorRect: DOMRect; origin: "selection" | "offer"; onClose?: () => void };

/** The parts of a DOM node target resolution reads, so tests can pass plain objects. */
type NodeLike = { nodeType: number; parentElement: ElementLike | null };
type ElementLike = NodeLike & { tagName?: string; dataset?: DOMStringMap };

const CONTEXT_CHARS = 40;
const SELECTION_DELAY_MS = 250;
const STATUS_CLEAR_MS = 2000;
const EXCLUDED_TAGS = new Set(["BUTTON", "INPUT", "OPTION", "SELECT", "TEXTAREA"]);
const TEMPLATE = `
  <button class="smfb-launcher" type="button" data-smfb-ui aria-haspopup="dialog">
    <span class="smfb-launcher-label"></span><span class="smfb-badge">0</span>
  </button>
  <button class="smfb-add" type="button" data-smfb-ui>Comment</button>
  <div class="smfb-popover" role="dialog" aria-label="Add a comment" data-smfb-ui>
    <p class="smfb-place"></p>
    <q class="smfb-quote"></q>
    <textarea class="smfb-input" placeholder="Your comment" aria-label="Your comment"></textarea>
    <p class="smfb-error" role="alert" hidden></p>
    <div class="smfb-row">
      <span class="smfb-hint">Ctrl+Enter saves · Esc cancels</span>
      <button class="smfb-btn" type="button" data-act="popcancel">Cancel</button>
      <button class="smfb-btn smfb-primary" type="button" data-act="popsave">Save</button>
    </div>
  </div>
  <aside class="smfb-drawer" role="dialog" aria-modal="false" aria-hidden="true" inert>
    <header>
      <h2 class="smfb-drawer-title"></h2>
      <button class="smfb-btn" type="button" data-act="filecomment" hidden>Comment on file</button>
      <button class="smfb-btn" type="button" data-act="closedrawer">Close</button>
    </header>
    <div class="smfb-scope" role="group" aria-label="Comment scope" hidden>
      <button class="smfb-btn" type="button" data-act="scope-current" aria-pressed="false">Current file</button>
      <button class="smfb-btn smfb-primary" type="button" data-act="scope-all" aria-pressed="true">All files</button>
    </div>
    <div class="smfb-list"></div>
    <footer class="smfb-footer">
      <button class="smfb-btn smfb-primary" type="button" data-act="copyall">Copy open</button>
      <button class="smfb-btn" type="button" data-act="clear">Clear…</button>
      <span class="smfb-status" role="status"></span>
    </footer>
  </aside>
  <dialog class="smfb-dialog" data-smfb-ui aria-label="Copy comments">
    <p class="smfb-dialog-text">Copy this text and paste it in the chat.</p>
    <textarea class="smfb-input smfb-copy" readonly aria-label="Comments to copy"></textarea>
    <div class="smfb-row">
      <button class="smfb-btn" type="button" data-act="copydlgclose">Close</button>
    </div>
  </dialog>
  <dialog class="smfb-dialog smfb-confirm" data-smfb-ui aria-label="Clear comments?">
    <h2 class="smfb-confirm-title">Clear comments?</h2>
    <p class="smfb-dialog-text smfb-confirm-text"></p>
    <div class="smfb-row">
      <button class="smfb-btn" type="button" data-act="clear-cancel" autofocus>Cancel</button>
      <button class="smfb-btn smfb-danger" type="button" data-act="clear-confirm">Delete comments</button>
    </div>
  </dialog>
`;

let instanceCount = 0;

/**
 * Mount a comment instance and return its public controller.
 *
 * `root` is the element holding annotatable text and may be a function when the
 * host swaps the annotated document. Comments load from the server right away.
 */
export function mountFeedback(options: FeedbackOptions = {}): FeedbackController {
  return feedbackFrame()?.[FRAME_FEEDBACK_HOST]?.(document, options) ?? createFeedback(options);
}

/** Only the iframe created by the reader opts into shell-owned feedback. */
export function feedbackFrame(): FeedbackFrame | null {
  const frame = window.frameElement as FeedbackFrame | null;
  return frame?.[FRAME_FEEDBACK_HOST] && new URL(frame.src).pathname === location.pathname ? frame : null;
}

function createFeedback(options: FeedbackOptions) {
  let frameContent: FrameContent | null = null;
  let frameListeners: AbortController | null = null;
  const getRoot = () => frameContent
    ? frameContent.root()
    : typeof options.root === "function" ? options.root() : options.root;
  const title = options.title ?? "Comments";
  const sourceKind = options.sourceKind ?? "artifact";
  const artifact = options.artifact ?? pagePath();
  const onCountChange = options.onCountChange ?? null;
  const onNavigate = options.onNavigate ?? null;
  const backend = options.backend ?? serverBackend();

  const targets = new Map<string, ResolvedTarget>();
  const byElement = new Map<Element, ResolvedTarget>();
  // Question anchors never enter the selection map; only option prose is annotatable.
  let questions: ChoiceQuestion[] = [];
  const savingChoices = new Set<string>();
  const choiceErrors = new WeakMap<ChoiceQuestion, string>();
  // Browser verdicts for comments the server cannot judge (artifact pages), taken from the shown view.
  const outdated = new Map<string, boolean>();
  let comments: JudgedComment[] = [];
  let loadError: string | null = null;
  let loaded = false;
  let refreshing = false;
  let refreshVersion = 0;
  let commentRevision = 0;
  let pending: Pending | null = null;
  let saving = false;
  let selectionTimer: ReturnType<typeof setTimeout> | undefined;
  let statusTimer: ReturnType<typeof setTimeout> | undefined;
  // The edit or resolve form open in the drawer, with its typed text, which survives re-renders.
  let itemForm: ItemForm | null = null;
  let resolvedOpen = false;
  let fileSource: CommentSource | null = null;
  let currentFileOnly = false;
  let clearSnapshot: CommentIdentity[] | null = null;
  let clearing = false;
  let lastFocused: Element | null = null;
  const controller = new AbortController();
  const listen = <K extends keyof GlobalEventHandlersEventMap>(
    target: GlobalEventHandlers,
    type: K,
    handler: (event: GlobalEventHandlersEventMap[K]) => void,
  ) => target.addEventListener(type, handler, { signal: controller.signal });

  const instanceId = `smfb-${(instanceCount += 1)}`;
  const wrapper = document.createElement("div");
  // Marking the wrapper excludes every piece of chrome below it, so a host that
  // annotates a container holding the component never makes the drawer text a target.
  wrapper.className = "smfb";
  wrapper.dataset.smfbUi = "";
  wrapper.innerHTML = TEMPLATE;
  (options.container ?? document.body).append(wrapper);

  const els = {
    launcher: requireElement<HTMLButtonElement>(wrapper, ".smfb-launcher"),
    launcherLabel: requireElement(wrapper, ".smfb-launcher-label"),
    badge: requireElement(wrapper, ".smfb-badge"),
    add: requireElement<HTMLButtonElement>(wrapper, ".smfb-add"),
    popover: requireElement(wrapper, ".smfb-popover"),
    place: requireElement(wrapper, ".smfb-place"),
    quote: requireElement<HTMLQuoteElement>(wrapper, ".smfb-quote"),
    input: requireElement<HTMLTextAreaElement>(wrapper, ".smfb-input"),
    error: requireElement(wrapper, ".smfb-error"),
    save: requireElement<HTMLButtonElement>(wrapper, '[data-act="popsave"]'),
    drawer: requireElement(wrapper, ".smfb-drawer"),
    drawerTitle: requireElement(wrapper, ".smfb-drawer-title"),
    list: requireElement(wrapper, ".smfb-list"),
    status: requireElement(wrapper, ".smfb-status"),
    copy: requireElement<HTMLTextAreaElement>(wrapper, ".smfb-copy"),
    dialog: requireElement<HTMLDialogElement>(wrapper, ".smfb-dialog"),
    copyAll: requireElement<HTMLButtonElement>(wrapper, '[data-act="copyall"]'),
    fileComment: requireElement<HTMLButtonElement>(wrapper, '[data-act="filecomment"]'),
    scope: requireElement(wrapper, ".smfb-scope"),
    scopeCurrent: requireElement<HTMLButtonElement>(wrapper, '[data-act="scope-current"]'),
    scopeAll: requireElement<HTMLButtonElement>(wrapper, '[data-act="scope-all"]'),
    clear: requireElement<HTMLButtonElement>(wrapper, '[data-act="clear"]'),
    clearDialog: requireElement<HTMLDialogElement>(wrapper, ".smfb-confirm"),
    clearText: requireElement(wrapper, ".smfb-confirm-text"),
  };

  els.drawer.id = `${instanceId}-drawer`;
  els.input.id = `${instanceId}-input`;
  els.copy.id = `${instanceId}-copy`;
  els.clearText.id = `${instanceId}-clear-description`;
  els.clearDialog.setAttribute("aria-describedby", els.clearText.id);
  els.scope.hidden = sourceKind !== "doc";
  els.launcherLabel.textContent = title;
  els.drawerTitle.textContent = title;
  els.launcher.setAttribute("aria-controls", els.drawer.id);
  els.launcher.setAttribute("aria-expanded", "false");

  // --- public controller ---

  function registerTarget(target: FeedbackTarget) {
    if (!target?.id) throw new Error("A feedback target needs an id");
    addTarget(target);
    const registered = targets.get(target.id);
    recheckAnchors();
    renderFeedback();
    return () => {
      if (targets.get(target.id) === registered) unregisterTarget(target.id);
    };
  }

  function unregisterTarget(targetId: string) {
    removeTarget(targetId);
    renderFeedback();
  }

  function setTargets(list: FeedbackTarget[] | null | undefined) {
    for (const targetId of [...targets.keys()]) removeTarget(targetId);
    for (const target of list ?? []) {
      if (!target?.id) throw new Error("A feedback target needs an id");
      addTarget(target);
    }
    recheckAnchors();
    renderFeedback();
  }

  /** The comments this instance lists, in file order. */
  function getComments(scope = drawerScope()): ReviewComment[] {
    const visible = sourceKind === "artifact" ? visibleComments() : commentsInScope(comments, scope);
    return visible.map((comment) => structuredClone(comment));
  }

  /** Open the popover for a comment on a whole registered section. */
  function openSectionComment(targetId: string, anchor?: Element | null) {
    const target = targets.get(targetId);
    if (!target) return;
    const section = anchor ?? target.element;
    if (!section) return;

    const draft = sectionDraft(target, "", "", "");
    if (keepDraft(draft)) return;
    replacePending({ ...draft, anchorRect: elementRect(section), origin: "offer" });
    openPopover();
  }

  /** Open the popover for a comment the host describes, such as a whole-file comment. */
  function openComment(draft: CommentDraft, anchor: Element | DOMRect) {
    if (keepDraft(draft)) return;
    const rect = "getBoundingClientRect" in anchor ? elementRect(anchor) : anchor;
    replacePending({ ...draft, anchorRect: rect, origin: "offer" });
    openPopover();
  }

  /**
   * Offer a comment the host proposes, such as picked lines: the Comment button shows
   * at `anchorRect`, or an open popover takes the new place and keeps its text.
   * `onClose` runs once the offer is saved, cancelled or replaced.
   */
  function offerComment(draft: CommentDraft, anchorRect: DOMRect, onClose?: () => void) {
    if (keepDraft(draft)) {
      onClose?.();
      return;
    }
    const rect = frameContent ? frameRect(frameContent.frame, anchorRect) : anchorRect;
    const next: Pending = { ...draft, anchorRect: rect, origin: "offer", onClose };
    if (isPopoverOpen()) {
      replacePending(next);
      showPendingPlace();
      return;
    }
    replacePending(next);
    showAddButton(rect);
  }

  /** The file used for the current-file filter and the whole-file comment action. Null means there is no active file. */
  function setFileSource(source: CommentSource | null) {
    if (source?.kind !== fileSource?.kind || source?.path !== fileSource?.path) {
      cancelClear();
      resetSelectionOffer();
    }
    fileSource = source;
    els.fileComment.hidden = source === null;
    // A file edited on disk gets its new verdict when its view is shown.
    if (source !== null) void refresh();
    renderFeedback();
  }

  /** Drop an offer that is not being written yet, such as when the host clears its line pick. */
  function dismissOffer() {
    if (pending?.origin !== "offer" || isPopoverOpen()) return;
    dropPending();
    hideAddButton();
  }

  function openDrawer() {
    els.drawer.classList.add("smfb-open");
    els.drawer.setAttribute("aria-hidden", "false");
    els.drawer.inert = false;
    els.launcher.setAttribute("aria-expanded", "true");
    requireElement(els.drawer, '[data-act="closedrawer"]').focus();
    // The agent may have resolved comments meanwhile.
    void refresh();
  }

  function closeDrawer() {
    if (!els.drawer.classList.contains("smfb-open")) return;
    cancelClear();
    els.drawer.classList.remove("smfb-open");
    els.drawer.inert = true;
    els.drawer.setAttribute("aria-hidden", "true");
    els.launcher.setAttribute("aria-expanded", "false");
    els.launcher.focus();
  }

  /** Read the comments again from the server. */
  async function refresh(): Promise<void> {
    const version = ++refreshVersion;
    const revision = commentRevision;
    refreshing = true;
    els.clear.disabled = true;
    renderChoices();
    try {
      const listed = await backend.list();
      if (version !== refreshVersion) return;
      // A write that completed while listing may not appear in this snapshot.
      if (revision !== commentRevision) return refresh();
      comments = listed;
      loadError = null;
      loaded = true;
    } catch (error) {
      if (version !== refreshVersion) return;
      loadError = errorText(error);
    }
    refreshing = false;
    recheckAnchors();
    renderFeedback();
  }

  /** False while text AP typed is not saved yet, so a host can warn before leaving. */
  function isPersistent() {
    return !hasPopoverDraft() && itemForm === null;
  }

  function destroy() {
    detachFrame();
    controller.abort();
    clearTimeout(selectionTimer);
    clearTimeout(statusTimer);
    wrapper.remove();
  }

  /** Switch the selection source without moving the drawer into the frame. */
  function attachFrame(content: FrameContent) {
    detachFrame();
    frameContent = content;
    const listeners = (frameListeners = new AbortController());
    const signal = listeners.signal;
    content.document.addEventListener("selectionchange", queueSelection, { signal });
    // Scrolling a nested container also moves the range inside the frame.
    content.document.addEventListener("scroll", followFrameScroll, { capture: true, signal });
    window.addEventListener("scroll", followFrameScroll, { capture: true, signal });
    window.addEventListener("resize", followFrameScroll, { signal });
    content.document.defaultView?.addEventListener("resize", followFrameScroll, { signal });
    const root = content.root();
    if (root) questions = mountChoices(root, (question, option) => void saveChoice(question, option), signal);
    if (questions.length > 0) {
      const stylesheet = content.document.createElement("link");
      stylesheet.rel = "stylesheet";
      stylesheet.href = "/_show-me/feedback.css";
      content.document.head.append(stylesheet);
      signal.addEventListener("abort", () => stylesheet.remove(), { once: true });
    }
    cancelClear();
    renderFeedback();
    return () => {
      if (frameListeners === listeners) detachFrame();
    };
  }

  /** The element for a registered target, in either the reader or the framed document. */
  function targetElement(id: string) {
    return choiceElement(questions, id, questionState) ?? targets.get(id)?.element ?? null;
  }

  function artifactElement(path: string, id: string) {
    return frameContent?.artifactPath === path ? targetElement(id) : null;
  }

  function detachFrame() {
    if (!frameContent) return;
    frameListeners?.abort();
    questions = [];
    frameListeners = null;
    frameContent = null;
    resetSelectionOffer();
    cancelClear();
    setTargets([]);
  }

  function openFileComment() {
    if (!fileSource) return;
    // The popover opens below the action's place, near the top of the view, once the drawer is out of the way.
    const anchor = els.fileComment.getBoundingClientRect();
    closeDrawer();
    openComment({ source: fileSource, target: { kind: "file" }, quote: "", prefix: "", suffix: "" }, anchor);
  }

  // --- targets and anchors ---

  function addTarget(target: FeedbackTarget) {
    const normalized: ResolvedTarget = {
      id: target.id,
      label: target.label ?? target.id,
      sourceId: target.sourceId ?? (sourceKind === "artifact" ? artifact : target.id),
      sourceLabel: target.sourceLabel ?? "",
      element: target.element ?? null,
      lineOf: target.lineOf ?? null,
    };
    removeTarget(normalized.id);
    targets.set(normalized.id, normalized);
    if (normalized.element) byElement.set(normalized.element, normalized);
  }

  function removeTarget(targetId: string) {
    const existing = targets.get(targetId);
    if (!existing) return;
    targets.delete(targetId);
    if (existing.element && byElement.get(existing.element) === existing) byElement.delete(existing.element);
  }

  function sourceOf(target: ResolvedTarget): CommentSource {
    const kind = frameContent ? "artifact" : sourceKind;
    const path = frameContent?.artifactPath ?? (kind === "artifact" ? artifact : target.sourceId);
    const label = target.sourceLabel;
    return { kind, path, ...(label && label !== path ? { label } : {}) };
  }

  function sectionDraft(target: ResolvedTarget, quote: string, prefix: string, suffix: string): CommentDraft {
    return { source: sourceOf(target), target: { kind: "section", id: target.id, label: target.label }, quote, prefix, suffix };
  }

  /** Record whether each comment the server cannot judge still finds its quote in the shown view. */
  function recheckAnchors() {
    for (const comment of comments) {
      if (comment.outdated !== null) continue;
      const verdict = anchorVerdict(comment);
      if (verdict !== null) outdated.set(comment.id, verdict);
    }
  }

  /** True when the comment's quote is gone from the shown view, null when no shown view can tell. */
  function anchorVerdict(comment: ReviewComment): boolean | null {
    const { target } = comment;
    if (target.kind === "file") return false;
    if (choiceNavigationId(comment) && comment.quote === "") return false;

    const shown = [...targets.values()].filter((entry) => {
      const source = sourceOf(entry);
      return source.kind === comment.source.kind && source.path === comment.source.path;
    });
    if (shown.length === 0) return null;

    const lineView = shown.find((entry) => entry.lineOf);
    if (target.kind === "lines") return lineView?.element ? isOutdated(comment, lineView.element.textContent ?? "") : null;
    if (lineView) return null;

    const section = shown.find((entry) => entry.id === target.id);
    if (!section) return true;
    return section.element ? isOutdated(comment, section.element.textContent ?? "") : null;
  }

  function drawerScope(): CommentScope {
    if (sourceKind === "artifact") return { kind: "artifact", path: artifact };
    return currentFileOnly ? { kind: "current", source: fileSource, artifactPath: frameContent?.artifactPath } : { kind: "all" };
  }

  function visibleComments(): ReviewComment[] {
    return commentsInScope(comments, drawerScope());
  }

  function outdatedIds(): Set<string> {
    return new Set(comments.filter((comment) => comment.outdated ?? outdated.get(comment.id)).map((comment) => comment.id));
  }

  // --- selection capture ---

  function capturePending(): Pending | null {
    const root = getRoot();
    const selection = root?.ownerDocument.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
    const target = resolveTarget(range.startContainer, range.endContainer, { root, byElement });
    if (!target) return null;

    const rect = range.getBoundingClientRect();
    const anchorRect = frameContent ? visibleFrameRect(frameContent.frame, rect) : rect;
    if (!anchorRect) return null;
    if (target.lineOf) {
      const text = range.toString();
      const quote = text.trim();
      const start = target.lineOf(range.startContainer, range.startOffset);
      const end = target.lineOf(range.endContainer, range.endOffset);
      if (!quote || start === null || end === null) return null;
      const lines = selectedLines(text, start, end);
      return {
        source: sourceOf(target),
        target: { kind: "lines", ...lines },
        quote,
        prefix: "",
        suffix: "",
        anchorRect,
        origin: "selection",
      };
    }

    const quote = normalizeSpace(range.toString());
    if (!quote) return null;
    const prefix = boundedContext(target.element, range, "prefix");
    const suffix = boundedContext(target.element, range, "suffix");
    return { ...sectionDraft(target, quote, prefix, suffix), anchorRect, origin: "selection" };
  }

  function followSelection() {
    if (isPopoverOpen()) return;
    const captured = capturePending();
    if (captured) {
      replacePending(captured);
      showAddButton(captured.anchorRect);
      return;
    }
    // A collapsed selection ends a selection comment, but not a host's offer.
    if (pending?.origin === "selection") resetSelectionOffer();
  }

  function queueSelection() {
    clearTimeout(selectionTimer);
    selectionTimer = setTimeout(followSelection, SELECTION_DELAY_MS);
  }

  function followFrameScroll() {
    if (pending?.origin === "offer" || isPopoverOpen()) return;
    if (frameContent?.document.getSelection()?.isCollapsed === false) followSelection();
  }

  function keepDraft(draft: CommentDraft): boolean {
    if (!pending || !hasPopoverDraft()) return false;
    if (!saving && pending.source.kind === draft.source.kind && pending.source.path === draft.source.path) return false;
    els.input.focus();
    return true;
  }

  /** A navigation retires unsent offers, but leaves any typed draft at its original source. */
  function resetSelectionOffer() {
    clearTimeout(selectionTimer);
    if (hasPopoverDraft()) return;
    if (isPopoverOpen()) closePopover();
    else dropPending();
    hideAddButton();
  }

  function elementRect(element: Element) {
    const rect = element.getBoundingClientRect();
    return frameContent && element.ownerDocument === frameContent.document ? frameRect(frameContent.frame, rect) : rect;
  }

  function replacePending(next: Pending) {
    if (pending && pending !== next) pending.onClose?.();
    pending = next;
  }

  function dropPending() {
    const previous = pending;
    pending = null;
    previous?.onClose?.();
  }

  function showAddButton(rect: DOMRect) {
    const maxLeft = document.documentElement.clientWidth - 110;
    els.add.style.display = "block";
    const top = Math.min(rect.bottom + 6, document.documentElement.clientHeight - els.add.offsetHeight - 8);
    els.add.style.top = `${window.scrollY + Math.max(8, top)}px`;
    els.add.style.left = `${Math.max(8, Math.min(window.scrollX + rect.left, window.scrollX + maxLeft))}px`;
  }

  function hideAddButton() {
    els.add.style.display = "none";
  }

  // --- popover ---

  function isPopoverOpen() {
    return els.popover.style.display === "block";
  }

  function hasPopoverDraft() {
    return isPopoverOpen() && (saving || els.input.value.trim() !== "");
  }

  /** Show the popover for the pending comment; an open popover only takes the new place and keeps its text. */
  function openPopover() {
    if (!pending) return;
    if (isPopoverOpen()) {
      showPendingPlace();
      els.input.focus();
      return;
    }
    lastFocused = document.activeElement;
    els.input.value = "";
    showError("");
    showPendingPlace();
    els.popover.style.display = "block";
    const rect = pending.anchorRect;
    const maxLeft = document.documentElement.clientWidth - els.popover.offsetWidth - 8;
    const top = Math.min(rect.bottom + 8, document.documentElement.clientHeight - els.popover.offsetHeight - 8);
    els.popover.style.top = `${window.scrollY + Math.max(8, top)}px`;
    els.popover.style.left = `${Math.max(8, Math.min(window.scrollX + rect.left, window.scrollX + maxLeft))}px`;
    hideAddButton();
    els.input.focus();
  }

  function showPendingPlace() {
    if (!pending) return;
    els.place.textContent = placeLabel(pending);
    els.quote.textContent = pending.quote;
    els.quote.hidden = pending.quote === "";
    els.quote.classList.toggle("smfb-code", pending.target.kind === "lines");
  }

  function closePopover() {
    els.popover.style.display = "none";
    dropPending();
    if (lastFocused instanceof HTMLElement && document.contains(lastFocused) && lastFocused.getClientRects().length > 0) lastFocused.focus();
  }

  async function savePopover() {
    const text = els.input.value.trim();
    const saved = pending;
    if (!text || !saved || saving) return;
    const { anchorRect: _rect, origin: _origin, onClose: _onClose, ...draft } = saved;

    saving = true;
    els.save.disabled = true;
    try {
      const created = await backend.create({ ...draft, body: text });
      // A live list may have received the new record before the POST reply.
      if (!comments.some(({ id }) => id === created.id)) comments.push(created);
      commentRevision++;
    } catch (error) {
      // The popover keeps the text, so Save retries it.
      showError(`Not saved: ${errorText(error)}`);
      return;
    } finally {
      saving = false;
      els.save.disabled = false;
    }

    recheckAnchors();
    renderFeedback();
    // A line picked while saving took over the popover: it stays open for that place, emptied of the saved text.
    if (pending !== saved) {
      els.input.value = "";
      return;
    }
    closePopover();
    if (!frameContent || frameContent.artifactPath === saved.source.path) getRoot()?.ownerDocument.getSelection()?.removeAllRanges();
  }

  function showError(message: string) {
    els.error.textContent = message;
    els.error.hidden = message === "";
  }

  // --- artifact choices ---

  function questionSource(question: ChoiceQuestion): CommentSource {
    const path = frameContent?.artifactPath ?? artifact;
    const label = question.element.ownerDocument.title.trim();
    return { kind: "artifact", path, ...(label && label !== path ? { label } : {}) };
  }

  function questionState(question: ChoiceQuestion) {
    return choiceState(comments, questionSource(question), question.targetId, question.options);
  }

  function questionKey(question: ChoiceQuestion) {
    return JSON.stringify([questionSource(question).path, question.targetId]);
  }

  async function saveChoice(question: ChoiceQuestion, option: ChoiceOption) {
    const key = questionKey(question);
    if (!loaded || loadError || refreshing || savingChoices.has(key)) return;

    const state = questionState(question);
    if (state.kind === "blocked" || (state.kind === "selected" && state.optionId === option.id)) return;
    const draft: CommentDraft = {
      source: questionSource(question),
      target: { kind: "section", id: question.targetId, label: question.label },
      quote: "",
      prefix: "",
      suffix: "",
    };

    savingChoices.add(key);
    choiceErrors.delete(question);
    if (option.button.nextElementSibling !== question.status) option.button.after(question.status);
    renderChoices();
    try {
      const stored = await persistChoice(backend, draft, state, option);
      if (!stored) return;
      if (comments.some(({ id }) => id === stored.id)) {
        comments = comments.map((comment) => comment.id === stored.id ? stored : comment);
      } else {
        comments.push(stored);
      }
      commentRevision++;
      renderFeedback();
    } catch (error) {
      choiceErrors.set(question, `Choice not saved: ${errorText(error)}`);
    } finally {
      savingChoices.delete(key);
      renderChoices();
    }
  }

  function renderChoices() {
    for (const question of questions) {
      const state = questionState(question);
      const busy = savingChoices.has(questionKey(question));
      const blocked = busy || refreshing || !loaded || loadError !== null || state.kind === "blocked";
      for (const { id, button, marker } of question.options) {
        const selected = state.kind === "selected" && state.optionId === id;
        button.setAttribute("aria-pressed", String(selected));
        button.setAttribute("aria-disabled", String(blocked));
        marker.hidden = !selected;
      }

      let message = choiceErrors.get(question) ?? "";
      if (busy) message = "Saving choice…";
      else if (loadError) message = "Choices could not load. Reopen Comments to retry.";
      else if (!loaded) message = "Loading choices…";
      else if (state.kind === "blocked") message = state.reason === "conflict"
        ? "More than one answer is open. Review them in Comments."
        : "The open answer does not match an option. Review it in Comments.";
      if (question.status.textContent !== message) question.status.textContent = message;
    }
  }
  // --- drawer actions ---

  function startEditing(commentId: string) {
    if (itemForm) return showStatus("Finish or dismiss your current draft first.");
    const comment = comments.find((entry) => entry.id === commentId);
    if (!comment) return;
    itemForm = { kind: "edit", id: commentId, text: comment.body };
    renderFeedback();
    focusEnd(els.list.querySelector<HTMLTextAreaElement>(".smfb-item-edit"));
  }

  function startResolving(commentId: string) {
    if (itemForm) return showStatus("Finish or dismiss your current draft first.");
    itemForm = { kind: "resolve", id: commentId, text: "" };
    renderFeedback();
    els.list.querySelector<HTMLInputElement>(".smfb-item-note")?.focus();
  }

  function cancelItemForm() {
    itemForm = null;
    renderFeedback();
  }

  // A failed save leaves the form untouched, so the typed text stays for a retry.
  async function finishEditing(commentId: string, value: string) {
    const body = value.trim();
    if (!body || !(await applyChange(commentId, { body }))) return;
    if (itemForm?.id === commentId) itemForm = null;
    renderFeedback();
  }

  async function finishResolving(commentId: string, note: string) {
    if (!(await applyChange(commentId, { status: "resolved", note: note.trim() }))) return;
    if (itemForm?.id === commentId) itemForm = null;
    renderFeedback();
  }

  async function reopen(commentId: string) {
    if (await applyChange(commentId, { status: "open" })) renderFeedback();
  }

  /** Save one change; on failure the form stays as AP left it and the footer says why. */
  async function applyChange(commentId: string, change: CommentChange): Promise<boolean> {
    try {
      const updated = await backend.update(commentId, change);
      comments = comments.map((comment) => (comment.id === commentId ? updated : comment));
      commentRevision++;
      showStatus("");
      return true;
    } catch (error) {
      showStatus(`Not saved: ${errorText(error)}`, { error: true });
      return false;
    }
  }

  async function deleteComment(commentId: string) {
    try {
      await backend.remove(commentId);
    } catch (error) {
      showStatus(`Not deleted: ${errorText(error)}`, { error: true });
      return;
    }
    comments = comments.filter((comment) => comment.id !== commentId);
    commentRevision++;
    outdated.delete(commentId);
    showStatus("");
    if (itemForm?.id === commentId) itemForm = null;
    renderFeedback();
  }

  function showStatus(message: string, { error = false, persistent = false } = {}) {
    clearTimeout(statusTimer);
    els.status.textContent = message;
    els.status.classList.toggle("smfb-status-error", error);
    // Errors stay until the next message, so AP can read them.
    if (!message || error || persistent) return;
    statusTimer = setTimeout(() => {
      els.status.textContent = "";
    }, STATUS_CLEAR_MS);
  }

  function setScope(currentOnly: boolean) {
    if (sourceKind !== "doc" || currentFileOnly === currentOnly || (currentOnly && !fileSource)) return;
    cancelClear();
    currentFileOnly = currentOnly;
    renderFeedback();
  }

  function askToClear() {
    if (els.clear.disabled || els.clearDialog.open || els.dialog.open) return;
    const scope = drawerScope();
    const snapshot = visibleComments().map(({ id, createdAt }) => ({ id, createdAt }));
    if (snapshot.length === 0) return;

    let where: string;
    if (scope.kind === "all") where = "across all files";
    else if (scope.kind === "artifact") where = `from this artifact (${scope.path})`;
    else if (scope.source) where = `from the current file (${pagePath(scope.source.path)})`;
    else return;

    const count = snapshot.length;
    els.clearText.textContent = `Permanently delete ${count} ${count === 1 ? "comment" : "comments"} ${where}? This includes resolved and outdated comments.`;
    clearSnapshot = snapshot;
    els.clearDialog.showModal();
  }

  function cancelClear() {
    clearSnapshot = null;
    if (els.clearDialog.open) els.clearDialog.close();
  }

  async function clearConfirmed() {
    if (!els.clearDialog.open || !clearSnapshot || clearing) return;
    const snapshot = clearSnapshot;
    cancelClear();
    clearing = true;
    els.clear.disabled = true;
    requireElement<HTMLElement>(els.drawer, '[data-act="closedrawer"]').focus();
    showStatus("Deleting comments…", { persistent: true });

    try {
      const deleted = await backend.clear(snapshot);
      const confirmed = new Map(snapshot.map(({ id, createdAt }) => [id, createdAt]));
      comments = comments.filter(({ id, createdAt }) => {
        if (confirmed.get(id) !== createdAt) return true;
        outdated.delete(id);
        return false;
      });
      commentRevision++;
      renderFeedback();
      showStatus(deleted === 0 ? "The selected comments were already gone." : `Deleted ${deleted} ${deleted === 1 ? "comment" : "comments"}.`);
    } catch (error) {
      showStatus(`Could not confirm deletion: ${errorText(error)}`, { error: true });
    }
    // A lost reply may still have saved the change, and another tab may have added comments.
    await refresh();
    clearing = false;
    renderFeedback();
  }

  async function copyAll() {
    if (els.copyAll.disabled) return;
    const open = visibleComments().filter((comment) => comment.status === "open");
    if (open.length === 0) return;
    const text = formatHandback(open, { outdatedIds: outdatedIds() });
    try {
      await navigator.clipboard.writeText(text);
      showStatus("Copied");
      return;
    } catch {
      // The clipboard API needs a secure origin; plain internal HTTP does not provide one.
    }
    if (els.clearDialog.open || els.dialog.open || !els.drawer.classList.contains("smfb-open")) return;
    els.copy.value = text;
    els.dialog.showModal();
    els.copy.focus();
    els.copy.select();
    let copied = false;
    try {
      copied = document.execCommand("copy");
    } catch {
      // Unsupported: the selected text stays available for manual copying.
    }
    if (copied) {
      els.dialog.close();
      showStatus("Copied");
    }
  }

  // --- rendering ---

  function renderFeedback() {
    renderChoices();
    const formFocused = document.activeElement?.closest<HTMLInputElement | HTMLTextAreaElement>(".smfb-item-edit, .smfb-item-note, .smfb-recovery");
    const selection = formFocused && [formFocused.selectionStart, formFocused.selectionEnd, formFocused.selectionDirection] as const;
    const scroll = els.list.scrollTop;
    const visible = visibleComments();
    const groups = groupComments(visible, outdatedIds());
    const openCount = groups.open.length + groups.outdated.length;
    // The launcher still reports the whole review (or the standalone artifact), even when the drawer is filtered.
    const badgeCount = (sourceKind === "doc" ? comments : visible).filter((comment) => comment.status === "open").length;
    els.badge.textContent = String(badgeCount);
    els.copyAll.disabled = openCount === 0 || loadError !== null;
    els.clear.disabled = visible.length === 0 || !loaded || loadError !== null || refreshing || clearing;
    els.scopeCurrent.disabled = fileSource === null;
    els.scopeCurrent.setAttribute("aria-pressed", String(currentFileOnly));
    els.scopeCurrent.classList.toggle("smfb-primary", currentFileOnly);
    els.scopeAll.setAttribute("aria-pressed", String(!currentFileOnly));
    els.scopeAll.classList.toggle("smfb-primary", !currentFileOnly);
    els.list.replaceChildren();

    if (loadError) els.list.append(paragraph("smfb-empty smfb-load-error", `Comments could not be loaded: ${loadError} Close and reopen to retry.`));
    else if (currentFileOnly && !fileSource) els.list.append(paragraph("smfb-empty", "No file is open."));
    else if (!loaded) els.list.append(paragraph("smfb-empty", "Loading comments…"));
    else if (visible.length === 0) {
      const message = currentFileOnly ? "No comments on this file." : "No comments yet. Select text, then press Comment.";
      els.list.append(paragraph("smfb-empty", message));
    }

    if (groups.open.length > 0) els.list.append(renderGroup("Open", groups.open, itemForm));
    if (groups.outdated.length > 0) {
      const group = renderGroup("Outdated", groups.outdated, itemForm);
      group.querySelector("h3")!.after(paragraph("smfb-group-hint", "The quoted text is no longer in the file."));
      els.list.append(group);
    }
    if (groups.resolved.length > 0) els.list.append(renderResolved(groups.resolved, resolvedOpen, itemForm));

    // A deletion or resolution in another tab must not throw away an unfinished draft.
    if (itemForm && !comments.some((comment) => comment.id === itemForm?.id && comment.status === "open")) {
      const recovery = document.createElement("textarea");
      recovery.className = "smfb-input smfb-recovery";
      recovery.setAttribute("aria-label", "Unsent draft");
      recovery.readOnly = true;
      recovery.value = itemForm.text;
      els.list.prepend(
        paragraph("smfb-empty", "This comment is no longer open. Copy your draft before dismissing it."),
        recovery,
        renderActions([["cancelform", "Dismiss"]]),
      );
    }
    if (selection) {
      const field = els.list.querySelector<HTMLInputElement | HTMLTextAreaElement>(".smfb-item-edit, .smfb-item-note, .smfb-recovery");
      field?.focus({ preventScroll: true });
      field?.setSelectionRange(selection[0], selection[1], selection[2] ?? undefined);
    }
    els.list.scrollTop = scroll;
    if (onCountChange) onCountChange(badgeCount);
    options.onCommentsChange?.(comments);
    if (frameContent?.onCountChange) {
      const path = frameContent.artifactPath;
      frameContent.onCountChange(comments.filter(({ source, status }) => source.kind === "artifact" && source.path === path && status === "open").length);
    }
  }

  // --- wiring ---

  // Selection changes cover mouse, keyboard and touch selection alike; the delay
  // lets a drag finish before the button moves.
  listen(document, "selectionchange", () => {
    if (!frameContent) queueSelection();
  });
  listen(els.add, "click", openPopover);
  listen(els.launcher, "click", () => {
    if (els.drawer.classList.contains("smfb-open")) closeDrawer();
    else openDrawer();
  });
  listen(wrapper, "click", (event) => {
    // Clicks inside the wrapper target its elements, never text nodes.
    const origin = event.target as Element;
    const action = origin.closest<HTMLElement>("[data-act]")?.dataset.act;
    const item = origin.closest<HTMLElement>(".smfb-item");
    const id = item?.dataset.id ?? "";
    if (action === "closedrawer") closeDrawer();
    if (action === "filecomment") openFileComment();
    if (action === "popcancel") closePopover();
    if (action === "popsave") void savePopover();
    if (action === "copydlgclose") els.dialog.close();
    if (action === "copyall") void copyAll();
    if (action === "scope-current") setScope(true);
    if (action === "scope-all") setScope(false);
    if (action === "clear") askToClear();
    if (action === "clear-cancel") cancelClear();
    if (action === "clear-confirm") void clearConfirmed();
    // Item actions sit inside an item, which carries the comment id.
    if (action === "edit") startEditing(id);
    if (action === "resolve") startResolving(id);
    if (action === "cancelform") cancelItemForm();
    if (action === "saveedit") void finishEditing(id, requireElement<HTMLTextAreaElement>(item!, ".smfb-item-edit").value);
    if (action === "saveresolve") void finishResolving(id, requireElement<HTMLInputElement>(item!, ".smfb-item-note").value);
    if (action === "reopen") void reopen(id);
    if (action === "delete") void deleteComment(id);
    if (action === "place") navigate(id);
  });
  // Toggle events do not bubble, so the wrapper listens in the capture phase.
  wrapper.addEventListener(
    "toggle",
    (event) => {
      const details = event.target as HTMLDetailsElement;
      if (details.classList?.contains("smfb-resolved")) resolvedOpen = details.open;
    },
    { capture: true, signal: controller.signal },
  );
  listen(els.input, "keydown", (event) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void savePopover();
    }
    if (event.key === "Escape") {
      event.preventDefault();
      closePopover();
    }
  });
  listen(wrapper, "keydown", (event) => {
    const form = (event.target as Element).closest?.<HTMLElement>(".smfb-item-edit, .smfb-item-note");
    if (!form) return;
    const id = form.closest<HTMLElement>(".smfb-item")!.dataset.id!;
    const value = (form as HTMLInputElement | HTMLTextAreaElement).value;
    const submit = event.key === "Enter" && (event.ctrlKey || event.metaKey || form.tagName === "INPUT");
    if (submit) {
      event.preventDefault();
      if (form.classList.contains("smfb-item-edit")) void finishEditing(id, value);
      else void finishResolving(id, value);
    }
    if (event.key === "Escape") {
      event.preventDefault();
      cancelItemForm();
    }
  });
  listen(wrapper, "input", (event) => {
    const field = (event.target as Element).closest?.<HTMLInputElement | HTMLTextAreaElement>(".smfb-item-edit, .smfb-item-note");
    if (!field || !itemForm) return;
    itemForm.text = field.value;
    if (itemForm.kind === "edit") {
      requireElement<HTMLButtonElement>(field.closest(".smfb-item")!, '[data-act="saveedit"]').disabled = field.value.trim() === "";
    }
  });
  listen(els.clearDialog, "cancel", (event) => {
    event.preventDefault();
    cancelClear();
  });
  listen(document, "keydown", (event) => {
    if (event.key !== "Escape") return;
    if (els.clearDialog.open || els.dialog.open) return;
    if (els.popover.contains(document.activeElement)) return;
    if (document.activeElement?.closest?.(".smfb-item-edit, .smfb-item-note")) return;
    dismissOffer();
    closeDrawer();
  });

  function navigate(commentId: string) {
    const comment = comments.find((entry) => entry.id === commentId);
    if (!comment) return;
    const choiceId = choiceNavigationId(comment);
    const targetId = choiceId ?? (comment.target.kind === "section" ? comment.target.id : "");
    const place = { sourceId: comment.source.path, sourceKind: comment.source.kind, targetId, target: comment.target };
    const localArtifact = comment.source.kind === "artifact" && comment.source.path === frameContent?.artifactPath;
    const handle = localArtifact ? frameContent?.onNavigate ?? onNavigate : onNavigate;
    if (handle) handle(place);
    else if (targetId && comment.source.kind === "artifact" && sourceKind === "artifact" && comment.source.path === artifact) {
      targetElement(targetId)?.scrollIntoView({ block: "start" });
    }
  }

  const root = getRoot();
  if (sourceKind === "artifact" && root) {
    questions = mountChoices(root, (question, option) => void saveChoice(question, option), controller.signal);
  }
  renderFeedback();
  void refresh();

  return {
    registerTarget,
    unregisterTarget,
    setTargets,
    attachFrame,
    targetElement,
    artifactElement,
    getComments,
    openSectionComment,
    openComment,
    offerComment,
    dismissOffer,
    setFileSource,
    openDrawer,
    closeDrawer,
    refresh,
    destroy,
    isPersistent,
  };
}

/**
 * Find the single registered target containing both endpoints of a selection.
 *
 * Both endpoints must sit inside the annotated root and outside component UI or
 * form fields, so a drag that leaves the intended region is not annotatable.
 */
export function resolveTarget<T>(
  startNode: NodeLike | null,
  endNode: NodeLike | null,
  { root, byElement }: { root: ElementLike | null | undefined; byElement: Map<ElementLike, T> | null | undefined },
): T | null {
  if (!root || !byElement) return null;
  const start = walkToRoot(startNode, root, byElement);
  const end = walkToRoot(endNode, root, byElement);
  if (!start.insideRoot || !end.insideRoot) return null;
  if (!start.target || start.target !== end.target) return null;
  return start.target;
}

/** True when a node belongs to feedback chrome or an interactive form field. */
export function isExcludedNode(node: ElementLike): boolean {
  return node.dataset?.smfbUi !== undefined || EXCLUDED_TAGS.has(node.tagName ?? "");
}

/**
 * Split comments into the drawer's sections, keeping their order: open, open but
 * outdated (their id is in `outdatedIds`), and resolved.
 */
export function groupComments(comments: ReviewComment[], outdatedIds: ReadonlySet<string>): CommentGroups {
  const groups: CommentGroups = { open: [], outdated: [], resolved: [] };
  for (const comment of comments) {
    if (comment.status === "resolved") groups.resolved.push(comment);
    else if (outdatedIds.has(comment.id)) groups.outdated.push(comment);
    else groups.open.push(comment);
  }
  return groups;
}

/** Keep comments for the selected drawer scope in their stored order. */
export function commentsInScope<T extends ReviewComment>(comments: T[], scope: CommentScope): T[] {
  if (scope.kind === "all") return comments;
  if (scope.kind === "artifact") {
    return comments.filter(({ source }) => source.kind === "artifact" && source.path === scope.path);
  }
  if (!scope.source) return [];

  // Reader records use the URL path; artifact records use the decoded path or an authored identity.
  const { kind, path } = scope.source;
  const canonicalArtifact = kind === "doc" && /\.html?$/i.test(path) ? pagePath(path) : undefined;
  return comments.filter(({ source }) =>
    (source.kind === kind && source.path === path)
    || (source.kind === "artifact" && (source.path === canonicalArtifact || source.path === scope.artifactPath))
  );
}

/**
 * The lines a selected passage covers, from the lines of its two endpoints. Line
 * breaks the selection only grazes (a drag ending at the start of the next line)
 * do not count, so the range matches the trimmed quote.
 */
export function selectedLines(text: string, startLine: number, endLine: number): { start: number; end: number } {
  const leading = (/^\s*/.exec(text)?.[0].match(/\n/g) ?? []).length;
  const trailing = (/\s*$/.exec(text)?.[0].match(/\n/g) ?? []).length;
  const start = startLine + leading;
  return { start, end: Math.max(start, endLine - trailing) };
}

/** Short name of what a comment points at: `path:12-14`, `path` with a section, or the whole file. */
export function placeLabel(comment: Pick<ReviewComment, "source" | "target">): string {
  const { source, target } = comment;
  const name = source.label ?? source.path;
  if (target.kind === "lines") return formatLineRange(source.path, target);
  if (target.kind === "file") return `${name} · whole file`;
  return target.label && target.label !== name ? `${name} · ${target.label}` : name;
}

/** Decode a URL path to its root-relative file path. By default this identifies the current artifact. */
export function pagePath(path = window.location.pathname): string {
  try {
    path = decodeURIComponent(path);
  } catch {
    // A malformed escape keeps the raw path rather than breaking the page.
  }
  path = path.replace(/^\/+/, "");
  return path === "" ? "index.html" : path;
}

/** An edit or resolve form open on one comment, with the text typed so far. */
type ItemForm = { kind: "edit" | "resolve"; id: string; text: string };

function renderGroup(title: string, comments: ReviewComment[], form: ItemForm | null): HTMLElement {
  const group = document.createElement("section");
  group.className = "smfb-group";
  const heading = document.createElement("h3");
  heading.className = "smfb-group-title";
  heading.textContent = `${title} (${comments.length})`;
  group.append(heading, ...comments.map((comment) => renderItem(comment, form)));
  return group;
}

function renderResolved(comments: ReviewComment[], open: boolean, form: ItemForm | null): HTMLElement {
  const group = document.createElement("details");
  group.className = "smfb-group smfb-resolved";
  group.open = open;
  const summary = document.createElement("summary");
  summary.className = "smfb-group-title";
  summary.textContent = `Resolved (${comments.length})`;
  group.append(summary, ...comments.map((comment) => renderItem(comment, form)));
  return group;
}

function renderItem(comment: ReviewComment, form: ItemForm | null): HTMLElement {
  const item = document.createElement("article");
  item.className = "smfb-item";
  item.dataset.id = comment.id;

  const place = document.createElement("button");
  place.type = "button";
  place.className = "smfb-item-source";
  place.dataset.act = "place";
  place.textContent = placeLabel(comment);
  item.append(place);

  if (comment.quote) {
    const quote = document.createElement("q");
    quote.className = comment.target.kind === "lines" ? "smfb-item-quote smfb-code" : "smfb-item-quote";
    quote.textContent = comment.quote;
    item.append(quote);
  }

  if (comment.status === "open" && form?.kind === "edit" && form.id === comment.id) {
    const editor = document.createElement("textarea");
    editor.className = "smfb-input smfb-item-edit";
    editor.id = `smfb-edit-${comment.id}`;
    editor.setAttribute("aria-label", "Edit comment");
    editor.value = form.text;
    const actions = renderActions([["cancelform", "Cancel"], ["saveedit", "Save"]]);
    requireElement<HTMLButtonElement>(actions, '[data-act="saveedit"]').disabled = form.text.trim() === "";
    item.append(editor, actions);
    return item;
  }

  item.append(paragraph("smfb-item-text", comment.body));

  if (comment.status === "resolved") {
    const note = comment.resolution?.note ? `Resolved: ${comment.resolution.note}` : "Resolved";
    item.append(paragraph("smfb-item-resolution", note), renderActions([["reopen", "Reopen"], ["delete", "Delete"]]));
    return item;
  }

  if (form?.kind === "resolve" && form.id === comment.id) {
    const note = document.createElement("input");
    note.type = "text";
    note.value = form.text;
    note.className = "smfb-input smfb-item-note";
    note.placeholder = "Resolution note (optional)";
    note.setAttribute("aria-label", "Resolution note");
    item.append(note, renderActions([["cancelform", "Cancel"], ["saveresolve", "Resolve"]]));
    return item;
  }

  item.append(renderActions([["edit", "Edit"], ["resolve", "Resolve"], ["delete", "Delete"]]));
  return item;
}

function renderActions(buttons: [string, string][]): HTMLElement {
  const actions = document.createElement("div");
  actions.className = "smfb-item-actions";
  for (const [action, label] of buttons) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = action.startsWith("save") ? "smfb-item-act smfb-primary" : "smfb-item-act";
    button.dataset.act = action;
    button.textContent = label;
    actions.append(button);
  }
  return actions;
}

function paragraph(className: string, text: string): HTMLParagraphElement {
  const element = document.createElement("p");
  element.className = className;
  element.textContent = text;
  return element;
}

function focusEnd(input: HTMLInputElement | HTMLTextAreaElement | null) {
  input?.focus();
  input?.setSelectionRange(input.value.length, input.value.length);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function frameRect(frame: HTMLIFrameElement, rect: DOMRect): DOMRect {
  const bounds = frame.getBoundingClientRect();
  return new DOMRect(bounds.left + frame.clientLeft + rect.left, bounds.top + frame.clientTop + rect.top, rect.width, rect.height);
}

/** Clip a selection to the frame's visible area before positioning the affordance. */
function visibleFrameRect(frame: HTMLIFrameElement, rect: DOMRect): DOMRect | null {
  const left = Math.max(0, rect.left);
  const right = Math.min(frame.clientWidth, rect.right);
  const top = Math.max(0, rect.top);
  const bottom = Math.min(frame.clientHeight, rect.bottom);
  if (right <= left || bottom <= top) return null;
  const visible = frameRect(frame, new DOMRect(left, top, right - left, bottom - top));
  if (visible.bottom <= 0 || visible.top >= document.documentElement.clientHeight) return null;
  return visible;
}

function walkToRoot<T>(
  node: NodeLike | null,
  root: ElementLike,
  byElement: Map<ElementLike, T>,
): { insideRoot: boolean; target: T | null } {
  let target: T | null = null;
  // Node type 1 is an element.
  let current = node?.nodeType === 1 ? (node as ElementLike) : (node?.parentElement ?? null);
  while (current) {
    if (isExcludedNode(current)) return { insideRoot: false, target: null };
    if (!target && byElement.has(current)) target = byElement.get(current) ?? null;
    if (current === root) return { insideRoot: true, target };
    current = current.parentElement;
  }
  return { insideRoot: false, target: null };
}

function boundedContext(element: Element | null, range: Range, side: "prefix" | "suffix"): string {
  if (!element) return "";
  try {
    const probe = element.ownerDocument.createRange();
    probe.selectNodeContents(element);
    if (side === "prefix") probe.setEnd(range.startContainer, range.startOffset);
    else probe.setStart(range.endContainer, range.endOffset);
    const text = normalizeSpace(probe.toString());
    return side === "prefix" ? text.slice(-CONTEXT_CHARS) : text.slice(0, CONTEXT_CHARS);
  } catch {
    return "";
  }
}

function normalizeSpace(text: string): string {
  return String(text).replace(/\s+/g, " ").trim();
}
