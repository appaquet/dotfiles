/**
 * Shared text-feedback component for show-me artifacts and the docs reader.
 *
 * A host mounts one instance over an annotatable text root and registers the
 * targets a comment may belong to: a document, a section, or any authored text
 * region. The component owns selection capture, the comment popover, and the
 * feedback drawer, and never mutates the host document.
 */

import { requireElement } from "../dom.ts";
import type { StorageLike } from "../storage.ts";

/** A text region a comment may belong to, as a host registers it. */
export type FeedbackTarget = {
  id: string;
  label?: string;
  sourceId?: string;
  sourceLabel?: string;
  element?: Element | null;
};

/** A stored comment, as persisted per artifact and exported in the handback text. */
export type FeedbackComment = {
  v: number;
  id: string;
  sourceId: string;
  sourceLabel: string;
  targetId: string;
  targetLabel: string;
  quote: string;
  prefix: string;
  suffix: string;
  comment: string;
  createdAt: number;
};

/** Where a comment's source link leads: the document and the region inside it. */
export type FeedbackPlace = { sourceId: string; targetId: string };

/** Options of `mountFeedback`; every field has a default. */
export type FeedbackOptions = {
  root?: Element | null | (() => Element | null);
  title?: string;
  artifact?: string;
  onCountChange?: ((count: number) => void) | null;
  onNavigate?: ((place: FeedbackPlace) => void) | null;
  storage?: StorageLike | null;
  container?: Element;
};

/** The controller `mountFeedback` returns to its host. */
export type FeedbackController = ReturnType<typeof mountFeedback>;

/** A registered target with its defaults filled in. */
type ResolvedTarget = Required<FeedbackTarget>;

/** Fields of a comment captured from a selection or a section, before it is saved. */
type PendingComment = Omit<FeedbackComment, "v" | "id" | "comment" | "createdAt"> & { anchorRect: DOMRect };

/** The parts of a DOM node target resolution reads, so tests can pass plain objects. */
type NodeLike = { nodeType: number; parentElement: ElementLike | null };
type ElementLike = NodeLike & { tagName?: string; dataset?: DOMStringMap };

const SCHEMA_VERSION = 1;
const CONTEXT_CHARS = 40;
const SELECTION_DELAY_MS = 250;
const STATUS_CLEAR_MS = 2000;
const STORAGE_PREFIX = "smfb:";
const EXCLUDED_TAGS = new Set(["BUTTON", "INPUT", "OPTION", "SELECT", "TEXTAREA"]);
const TEMPLATE = `
  <button class="smfb-launcher" type="button" data-smfb-ui aria-haspopup="dialog">
    <span class="smfb-launcher-label"></span><span class="smfb-badge">0</span>
  </button>
  <button class="smfb-add" type="button" data-smfb-ui>Comment</button>
  <div class="smfb-popover" role="dialog" aria-label="Add a comment" data-smfb-ui>
    <q class="smfb-quote"></q>
    <textarea class="smfb-input" placeholder="Your comment" aria-label="Your comment"></textarea>
    <div class="smfb-row">
      <span class="smfb-hint">Ctrl+Enter saves · Esc cancels</span>
      <button class="smfb-btn" type="button" data-act="popcancel">Cancel</button>
      <button class="smfb-btn smfb-primary" type="button" data-act="popsave">Save</button>
    </div>
  </div>
  <aside class="smfb-drawer" role="dialog" aria-modal="false" aria-hidden="true">
    <header>
      <h2 class="smfb-drawer-title"></h2>
      <button class="smfb-btn" type="button" data-act="closedrawer">Close</button>
    </header>
    <div class="smfb-list"></div>
    <footer class="smfb-footer">
      <button class="smfb-btn smfb-primary" type="button" data-act="copyall">Copy all</button>
      <button class="smfb-btn" type="button" data-act="clearall">Clear all</button>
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
`;

let instanceCount = 0;
let commentSequence = 0;

/**
 * Mount a feedback instance and return its public controller.
 *
 * `root` is the element holding annotatable text and may be a function when the
 * host swaps the annotated document. `artifact` scopes persisted drafts.
 */
export function mountFeedback(options: FeedbackOptions = {}) {
  const getRoot = () => (typeof options.root === "function" ? options.root() : options.root);
  const title = options.title ?? "Feedback";
  const artifact = options.artifact ?? "artifact";
  const onCountChange = options.onCountChange ?? null;
  const onNavigate = options.onNavigate ?? null;
  const storage = options.storage ?? defaultStorage();

  const targets = new Map<string, ResolvedTarget>();
  const byElement = new Map<Element, ResolvedTarget>();
  const comments = readDraft(storage, artifact);
  let persistent = storage !== null;
  let pending: PendingComment | null = null;
  let selectionTimer: ReturnType<typeof setTimeout> | undefined;
  let statusTimer: ReturnType<typeof setTimeout> | undefined;
  let editingId: string | null = null;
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
    quote: requireElement<HTMLQuoteElement>(wrapper, ".smfb-quote"),
    input: requireElement<HTMLTextAreaElement>(wrapper, ".smfb-input"),
    drawer: requireElement(wrapper, ".smfb-drawer"),
    drawerTitle: requireElement(wrapper, ".smfb-drawer-title"),
    list: requireElement(wrapper, ".smfb-list"),
    status: requireElement(wrapper, ".smfb-status"),
    copy: requireElement<HTMLTextAreaElement>(wrapper, ".smfb-copy"),
    dialog: requireElement<HTMLDialogElement>(wrapper, ".smfb-dialog"),
    copyAll: requireElement<HTMLButtonElement>(wrapper, '[data-act="copyall"]'),
    clearAll: requireElement<HTMLButtonElement>(wrapper, '[data-act="clearall"]'),
  };

  els.drawer.id = `${instanceId}-drawer`;
  els.input.id = `${instanceId}-input`;
  els.copy.id = `${instanceId}-copy`;
  els.launcherLabel.textContent = title;
  els.drawerTitle.textContent = title;
  els.launcher.setAttribute("aria-controls", els.drawer.id);
  els.launcher.setAttribute("aria-expanded", "false");

  // --- public controller ---

  function registerTarget(target: FeedbackTarget) {
    if (!target?.id) throw new Error("A feedback target needs an id");
    const normalized: ResolvedTarget = {
      id: target.id,
      label: target.label ?? target.id,
      sourceId: target.sourceId ?? target.id,
      sourceLabel: target.sourceLabel ?? target.label ?? target.id,
      element: target.element ?? null,
    };
    targets.set(normalized.id, normalized);
    if (normalized.element) byElement.set(normalized.element, normalized);
    return () => unregisterTarget(normalized.id);
  }

  function unregisterTarget(targetId: string) {
    const existing = targets.get(targetId);
    if (!existing) return;
    targets.delete(targetId);
    if (existing.element && byElement.get(existing.element) === existing) {
      byElement.delete(existing.element);
    }
  }

  function setTargets(list: FeedbackTarget[] | null | undefined) {
    for (const targetId of [...targets.keys()]) unregisterTarget(targetId);
    for (const target of list ?? []) registerTarget(target);
  }

  function getComments() {
    return comments.map((comment) => ({ ...comment }));
  }

  function openSectionComment(targetId: string, anchor?: Element | null) {
    const target = targets.get(targetId);
    if (!target) return;
    const rect = (anchor ?? target.element)?.getBoundingClientRect();
    if (!rect) return;
    pending = {
      targetId: target.id,
      targetLabel: target.label,
      sourceId: target.sourceId,
      sourceLabel: target.sourceLabel,
      quote: "",
      prefix: "",
      suffix: "",
      anchorRect: rect,
    };
    hideAddButton();
    openPopover();
  }

  function openDrawer() {
    els.drawer.classList.add("smfb-open");
    els.drawer.setAttribute("aria-hidden", "false");
    els.launcher.setAttribute("aria-expanded", "true");
    requireElement(els.drawer, '[data-act="closedrawer"]').focus();
  }

  function closeDrawer() {
    if (!els.drawer.classList.contains("smfb-open")) return;
    els.drawer.classList.remove("smfb-open");
    els.drawer.setAttribute("aria-hidden", "true");
    els.launcher.setAttribute("aria-expanded", "false");
    els.launcher.focus();
  }

  function destroy() {
    controller.abort();
    clearTimeout(selectionTimer);
    clearTimeout(statusTimer);
    wrapper.remove();
  }

  // --- selection capture ---

  function capturePending(): PendingComment | null {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
    const target = resolveTarget(range.startContainer, range.endContainer, {
      root: getRoot(),
      byElement,
    });
    if (!target) return null;
    const quote = normalizeSpace(range.toString());
    if (!quote) return null;
    return {
      targetId: target.id,
      targetLabel: target.label,
      sourceId: target.sourceId,
      sourceLabel: target.sourceLabel,
      quote,
      prefix: boundedContext(target.element, range, "prefix"),
      suffix: boundedContext(target.element, range, "suffix"),
      anchorRect: range.getBoundingClientRect(),
    };
  }

  function placeAddButton() {
    if (els.popover.style.display === "block") return;
    pending = capturePending();
    if (!pending) return hideAddButton();
    const rect = pending.anchorRect;
    const maxLeft = document.documentElement.clientWidth - 110;
    els.add.style.display = "block";
    els.add.style.top = `${window.scrollY + rect.bottom + 6}px`;
    els.add.style.left = `${Math.max(8, Math.min(window.scrollX + rect.left, window.scrollX + maxLeft))}px`;
  }

  function hideAddButton() {
    els.add.style.display = "none";
  }

  // --- popover ---

  function openPopover() {
    if (!pending) return;
    lastFocused = document.activeElement;
    const rect = pending.anchorRect;
    els.quote.textContent = pending.quote;
    els.quote.hidden = pending.quote === "";
    els.input.value = "";
    els.popover.style.display = "block";
    const maxLeft = document.documentElement.clientWidth - els.popover.offsetWidth - 8;
    els.popover.style.top = `${window.scrollY + rect.bottom + 8}px`;
    els.popover.style.left = `${Math.max(8, Math.min(window.scrollX + rect.left, window.scrollX + maxLeft))}px`;
    hideAddButton();
    els.input.focus();
  }

  function closePopover() {
    els.popover.style.display = "none";
    pending = null;
    if (lastFocused instanceof HTMLElement && document.contains(lastFocused)) lastFocused.focus();
  }

  function savePopover() {
    const text = els.input.value.trim();
    if (!text || !pending) return;
    comments.push(
      createComment({
        id: createCommentId(),
        ...pending,
        comment: text,
        createdAt: Date.now(),
      }),
    );
    persistDraft();
    renderFeedback();
    closePopover();
    window.getSelection()?.removeAllRanges();
  }

  function startEditing(commentId: string) {
    editingId = commentId;
    renderFeedback();
    const input = els.list.querySelector<HTMLTextAreaElement>(".smfb-item-edit");
    input?.focus();
    input?.setSelectionRange(input.value.length, input.value.length);
  }

  function finishEditing(commentId: string, value: string) {
    const text = value.trim();
    const comment = comments.find((entry) => entry.id === commentId);
    if (!text || !comment) return;
    comment.comment = text;
    editingId = null;
    persistDraft();
    renderFeedback();
  }

  function cancelEditing() {
    editingId = null;
    renderFeedback();
  }

  function deleteComment(commentId: string) {
    const index = comments.findIndex((entry) => entry.id === commentId);
    if (index === -1) return;
    comments.splice(index, 1);
    if (editingId === commentId) editingId = null;
    persistDraft();
    renderFeedback();
  }

  function clearAll() {
    if (comments.length === 0) return;
    if (!window.confirm(`Delete all ${comments.length} comments?`)) return;
    comments.length = 0;
    editingId = null;
    persistDraft();
    renderFeedback();
  }

  function persistDraft() {
    if (!storage) {
      persistent = false;
      return;
    }
    try {
      storage.setItem(STORAGE_PREFIX + artifact, JSON.stringify({ v: SCHEMA_VERSION, comments }));
      persistent = true;
    } catch {
      persistent = false;
    }
    if (!persistent) showStatus("Not saved in this browser — copy comments before closing.");
  }

  function showStatus(message: string) {
    clearTimeout(statusTimer);
    els.status.textContent = message;
    if (!message) return;
    statusTimer = setTimeout(() => {
      els.status.textContent = "";
    }, STATUS_CLEAR_MS);
  }

  async function copyAll() {
    if (comments.length === 0) return;
    const text = formatExport(comments);
    try {
      await navigator.clipboard.writeText(text);
      showStatus("Copied");
      return;
    } catch {
      // The clipboard API needs a secure origin; plain internal HTTP does not provide one.
    }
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
    els.badge.textContent = String(comments.length);
    els.list.replaceChildren();
    if (comments.length === 0) {
      const empty = document.createElement("p");
      empty.className = "smfb-empty";
      empty.textContent = "No comments yet. Select text, then press Comment.";
      els.list.append(empty);
    }
    for (const comment of comments) els.list.append(renderItem(comment, editingId));
    els.copyAll.disabled = comments.length === 0;
    els.clearAll.disabled = comments.length === 0;
    if (onCountChange) onCountChange(comments.length);
  }

  // --- wiring ---

  // Selection changes cover mouse, keyboard and touch selection alike; the delay
  // lets a drag finish before the button moves.
  listen(document, "selectionchange", () => {
    clearTimeout(selectionTimer);
    selectionTimer = setTimeout(placeAddButton, SELECTION_DELAY_MS);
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
    if (action === "closedrawer") closeDrawer();
    if (action === "popcancel") closePopover();
    if (action === "popsave") savePopover();
    if (action === "copydlgclose") els.dialog.close();
    if (action === "copyall") copyAll();
    if (action === "clearall") clearAll();
    // Item actions sit inside an item, which carries the comment id.
    if (action === "edit") startEditing(item!.dataset.id!);
    if (action === "canceledit") cancelEditing();
    if (action === "saveedit") finishEditing(item!.dataset.id!, requireElement<HTMLTextAreaElement>(item!, ".smfb-item-edit").value);
    if (action === "delete") deleteComment(item!.dataset.id!);
  });
  listen(els.input, "keydown", (event) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      savePopover();
    }
    if (event.key === "Escape") {
      event.preventDefault();
      closePopover();
    }
  });
  listen(wrapper, "keydown", (event) => {
    const editor = (event.target as Element).closest?.<HTMLTextAreaElement>(".smfb-item-edit");
    if (!editor) return;
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      finishEditing(editor.closest<HTMLElement>(".smfb-item")!.dataset.id!, editor.value);
    }
    if (event.key === "Escape") {
      event.preventDefault();
      cancelEditing();
    }
  });
  listen(wrapper, "input", (event) => {
    const editor = (event.target as Element).closest?.<HTMLTextAreaElement>(".smfb-item-edit");
    if (!editor) return;
    requireElement<HTMLButtonElement>(editor.closest(".smfb-item")!, '[data-act="saveedit"]').disabled =
      editor.value.trim() === "";
  });
  listen(document, "keydown", (event) => {
    if (event.key !== "Escape") return;
    if (els.popover.contains(document.activeElement)) return;
    if (document.activeElement?.closest?.(".smfb-item-edit")) return;
    closeDrawer();
  });
  listen(els.list, "click", (event) => {
    const link = (event.target as Element).closest<HTMLElement>("[data-source]");
    if (!link || !onNavigate) return;
    event.preventDefault();
    onNavigate({ sourceId: link.dataset.source!, targetId: link.dataset.target! });
  });

  renderFeedback();

  return {
    registerTarget,
    unregisterTarget,
    setTargets,
    getComments,
    openSectionComment,
    openDrawer,
    closeDrawer,
    destroy,
    isPersistent: () => persistent,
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
 * Build a stored comment record from captured selection context.
 *
 * `prefix` and `suffix` hold bounded text around the quote so a later reader can
 * tell repeated quotes apart; a whole-section comment keeps an empty quote.
 */
export function createComment({
  id,
  targetId,
  targetLabel,
  sourceId,
  sourceLabel,
  quote = "",
  prefix = "",
  suffix = "",
  comment,
  createdAt,
}: Omit<FeedbackComment, "v" | "quote" | "prefix" | "suffix"> & Partial<Pick<FeedbackComment, "quote" | "prefix" | "suffix">>): FeedbackComment {
  return {
    v: SCHEMA_VERSION,
    id,
    sourceId,
    sourceLabel,
    targetId,
    targetLabel,
    quote,
    prefix,
    suffix,
    comment,
    createdAt,
  };
}

/** Comment identifiers stay unique when several are created in one millisecond. */
export function createCommentId(now = Date.now, random = Math.random): string {
  commentSequence += 1;
  const salt = Math.floor(random() * 0x100000000).toString(36);
  return `smfb-${now().toString(36)}-${commentSequence.toString(36)}-${salt}`;
}

/**
 * Render comments as plain text grouped by source, ready to paste into a chat.
 *
 * Each source gets a heading, each comment an optional section label, the exact
 * quote as a quoted block, and the comment text.
 */
export function formatExport(comments: FeedbackComment[]): string {
  const lines = ["Feedback"];
  for (const group of groupBySource(comments)) {
    const heading =
      group.sourceLabel && group.sourceLabel !== group.sourceId
        ? `${group.sourceLabel} (${group.sourceId})`
        : group.sourceId;
    lines.push("", `## ${heading}`);
    for (const comment of group.comments) {
      lines.push("");
      if (comment.targetLabel && comment.targetLabel !== comment.sourceLabel) {
        lines.push(`### ${comment.targetLabel}`, "");
      }
      if (comment.quote) {
        lines.push(...comment.quote.split("\n").map((line) => `> ${line}`), "");
      }
      lines.push(comment.comment);
    }
  }
  return `${lines.join("\n")}\n`;
}

/** Validate one stored comment, returning null for anything unusable. */
export function normalizeRecord(value: unknown): FeedbackComment | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (raw.v !== SCHEMA_VERSION) return null;
  for (const key of ["id", "sourceId", "sourceLabel", "targetId", "targetLabel", "comment"]) {
    if (typeof raw[key] !== "string" || raw[key] === "") return null;
  }
  if (typeof raw.createdAt !== "number" || !Number.isFinite(raw.createdAt)) return null;
  for (const key of ["quote", "prefix", "suffix"]) {
    if (raw[key] !== undefined && typeof raw[key] !== "string") return null;
  }
  // The checks above make every field below a string, or the number for createdAt.
  const record = raw as Omit<FeedbackComment, "quote" | "prefix" | "suffix"> &
    Partial<Pick<FeedbackComment, "quote" | "prefix" | "suffix">>;
  return createComment({
    id: record.id,
    sourceId: record.sourceId,
    sourceLabel: record.sourceLabel,
    targetId: record.targetId,
    targetLabel: record.targetLabel,
    quote: record.quote ?? "",
    prefix: record.prefix ?? "",
    suffix: record.suffix ?? "",
    comment: record.comment,
    createdAt: record.createdAt,
  });
}

/** Validate a stored draft payload, dropping entries that cannot be trusted. */
export function normalizeDraft(value: unknown): FeedbackComment[] {
  if (!value || typeof value !== "object") return [];
  const raw = value as Record<string, unknown>;
  if (raw.v !== SCHEMA_VERSION) return [];
  if (!Array.isArray(raw.comments)) return [];
  return raw.comments.map(normalizeRecord).filter((comment): comment is FeedbackComment => comment !== null);
}

type SourceGroup = { sourceId: string; sourceLabel: string; comments: FeedbackComment[] };

function groupBySource(comments: FeedbackComment[]): SourceGroup[] {
  const groups: SourceGroup[] = [];
  for (const comment of comments) {
    let group = groups.find((entry) => entry.sourceId === comment.sourceId);
    if (!group) {
      group = {
        sourceId: comment.sourceId,
        sourceLabel: comment.sourceLabel,
        comments: [],
      };
      groups.push(group);
    }
    group.comments.push(comment);
  }
  return groups;
}

/**
 * Load the stored draft for one artifact, ignoring anything that cannot be trusted.
 *
 * A missing or unusable storage returns an empty list so the host keeps working.
 */
export function readDraft(storage: Pick<StorageLike, "getItem"> | null | undefined, artifact: string): FeedbackComment[] {
  if (!storage) return [];
  try {
    // A missing key parses as JSON null, an empty draft.
    return normalizeDraft(JSON.parse(storage.getItem(STORAGE_PREFIX + artifact) ?? "null"));
  } catch {
    return [];
  }
}

function defaultStorage(): StorageLike | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function renderItem(comment: FeedbackComment, editingId: string | null): HTMLElement {
  const item = document.createElement("article");
  item.className = "smfb-item";
  item.dataset.id = comment.id;

  const source = document.createElement("button");
  source.type = "button";
  source.className = "smfb-item-source";
  source.dataset.source = comment.sourceId;
  source.dataset.target = comment.targetId;
  source.textContent = comment.sourceLabel;
  item.append(source);

  if (comment.quote) {
    const quote = document.createElement("q");
    quote.className = "smfb-item-quote";
    quote.textContent = comment.quote;
    item.append(quote);
  }

  if (editingId === comment.id) {
    const editor = document.createElement("textarea");
    editor.className = "smfb-input smfb-item-edit";
    editor.id = `smfb-edit-${comment.id}`;
    editor.setAttribute("aria-label", "Edit comment");
    editor.value = comment.comment;
    item.append(editor, renderItemActions(comment, true));
    return item;
  }

  const text = document.createElement("p");
  text.className = "smfb-item-text";
  text.textContent = comment.comment;
  item.append(text, renderItemActions(comment, false));
  return item;
}

function renderItemActions(comment: FeedbackComment, editing: boolean): HTMLElement {
  const actions = document.createElement("div");
  actions.className = "smfb-item-actions";
  const buttons: [string, string][] = editing
    ? [
        ["canceledit", "Cancel"],
        ["saveedit", "Save"],
      ]
    : [
        ["edit", "Edit"],
        ["delete", "Delete"],
      ];
  for (const [action, label] of buttons) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = action === "saveedit" ? "smfb-item-act smfb-primary" : "smfb-item-act";
    button.dataset.act = action;
    button.textContent = label;
    if (action === "saveedit") button.disabled = comment.comment.trim() === "";
    actions.append(button);
  }
  return actions;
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
    const probe = document.createRange();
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
