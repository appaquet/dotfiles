/**
 * Reader for show-me. Shows the live file at the current URL with a viewer chosen
 * by its kind (rendered Markdown, framed HTML or PDF, image, text, or file
 * information), builds the file tree from the server inventory, and mounts the
 * shared feedback component once per served root.
 */

import DOMPurify from "dompurify";
import { marked } from "marked";

import { type CommentDraft, type FeedbackController, type FeedbackPlace, type FeedbackTarget, mountFeedback } from "../comments/feedback.ts";
import { mountDiagrams } from "../diagrams/diagrams.ts";
import { requireElement } from "../dom.ts";
import { watchArtifactFrame } from "./frame.ts";
import { type Panel, clampPanelWidth, loadPanelWidth, savePanelWidth } from "./width.ts";
import { folderAncestors, loadOpenFolders, openCounts, saveOpenFolders } from "./tree.ts";
import { liveUpdates } from "./live.ts";
import {
  type Change,
  type ChangePrefs,
  type Scope,
  SCOPES,
  changeLabel,
  changesByPath,
  folderChangeCounts,
  loadChangePrefs,
  saveChangePrefs,
  statusMark,
  visiblePaths,
} from "./changes.ts";
import { TEXT_SIZE_LIMIT, fileKind, kindMarker, looksLikeText } from "./kind.ts";
import { highlightElement, languageForCode, languageForPath } from "./highlight.ts";

const RESERVED_PREFIX = "/_show-me/";
const TREE_ENDPOINT = "/_show-me/tree";
const CHANGES_ENDPOINT = "/_show-me/changes";
const HEADING_PATTERN = /^H[1-6]$/;
const HEADING_SELECTOR = "h1, h2, h3, h4, h5, h6";
const TEXT_ROW_SELECTOR = ".smd-text-line";

/** The served root's identity and every file path it holds, from the tree endpoint. */
type Inventory = { root: { id: string; label: string }; paths: string[] };

/** Status, size and type of a file, from its raw response headers. */
type FileInfo = { status: number; version: string | null; size: number; type: string };

/**
 * A loaded file and the viewer chosen for it. A failed response carries no
 * view; Markdown and text views carry the file's text.
 */
type LoadedFile = FileInfo &
  ({ view?: undefined } | { view: "markdown" | "text"; text: string } | { view: "html" | "pdf" | "image" | "info" });

/** Changed files of the selected set; `available` is false outside a jj repository. */
type ChangesState = { available: boolean; files: Change[]; error: string };

type ChangesResult = { ok: true; available: boolean; files: Change[] } | { ok: false; error: string };

type TreeNode = { folders: Map<string, TreeNode>; files: { name: string; path: string }[] };

type TreeView = { changed: Map<string, Change>; folderCounts: Map<string, number>; filtered: boolean };

type OutlineParent = { rank: number; item: HTMLLIElement; list: HTMLUListElement | null };

/** Lines picked from the line numbers of the text view; `anchor` is where a shift-click range starts. */
type LinePick = { anchor: number; start: number; end: number; token: number };

const els = {
  nav: requireElement(document, ".smd-nav"),
  tree: requireElement(document, ".smd-tree"),
  changes: requireElement(document, ".smd-changes"),
  changesToggle: requireElement<HTMLButtonElement>(document, ".smd-changes-toggle"),
  changesScope: requireElement<HTMLSelectElement>(document, ".smd-changes-scope"),
  changesRefresh: requireElement<HTMLButtonElement>(document, ".smd-changes-refresh"),
  changesError: requireElement(document, ".smd-changes-error"),
  navToggle: requireElement<HTMLButtonElement>(document, ".smd-navtoggle"),
  outline: requireElement(document, ".smd-outline"),
  outlineList: requireElement<HTMLUListElement>(document, ".smd-outline-list"),
  outlineToggle: requireElement<HTMLButtonElement>(document, ".smd-outlinetoggle"),
  title: requireElement(document, ".smd-title"),
  layout: requireElement(document, ".smd-layout"),
  main: requireElement(document, ".smd-main"),
  path: requireElement(document, ".smd-path"),
  raw: requireElement<HTMLAnchorElement>(document, ".smd-raw"),
  viewSwitch: requireElement(document, ".smd-view"),
  viewLinks: document.querySelectorAll<HTMLAnchorElement>(".smd-view a"),
  state: requireElement(document, ".smd-state"),
  doc: requireElement(document, ".smd-doc"),
};

// Drag-resizable panels: the element carrying each width variable, and whether
// dragging right widens the panel (strip on its right edge) or narrows it.
const RESIZABLE_PANELS: Record<Panel, { element: HTMLElement; cssVar: string; direction: number }> = {
  doc: { element: els.main, cssVar: "--smd-doc-width", direction: 1 },
  tree: { element: els.layout, cssVar: "--smd-tree-width", direction: 1 },
  outline: { element: els.main, cssVar: "--smd-outline-width", direction: -1 },
};

let counts = new Map<string, number>();
const countLabels = new Map<string, HTMLElement>();
const reader: {
  root: Inventory["root"];
  paths: string[];
  currentPath: string;
  currentSearch: string;
  version: string | null;
  token: number;
  abort: AbortController | null;
  feedback: FeedbackController | null;
  linePick: LinePick | null;
  linePicks: number;
  openFolders: Set<string>;
  changes: ChangesState;
  changePrefs: ChangePrefs;
  changesToken: number;
  reducedMotion: boolean;
} = {
  root: { id: "unknown", label: "Docs" },
  paths: [],
  currentPath: "",
  currentSearch: "",
  version: null,
  token: 0,
  abort: null,
  feedback: null,
  linePick: null,
  linePicks: 0,
  openFolders: new Set(),
  // Changed files of the selected set; `available` is false outside a jj repository.
  changes: { available: false, files: [], error: "" },
  changePrefs: { changedOnly: false, scope: "unreviewed" },
  changesToken: 0,
  reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
};

// --- startup ---

start();

async function start(): Promise<void> {
  // A reader inside a frame means a framed page navigated without the reader
  // catching it: show the file itself there instead of a reader in a reader.
  if (window.top !== window) {
    location.replace(rawHref(location.pathname) + location.hash);
    return;
  }

  try {
    const inventory = await fetchTree();
    if (!inventory) throw new Error("tree unavailable");
    reader.root = inventory.root;
    reader.paths = inventory.paths;
  } catch {
    setState("error", "The document list could not be loaded. Reload to try again.");
    return;
  }
  els.title.textContent = reader.root.label;
  reader.openFolders = loadOpenFolders(reader.root.id);
  reader.changePrefs = loadChangePrefs(reader.root.id);
  initChangesToolbar();
  reader.feedback = mountFeedback({
    root: () => els.doc,
    sourceKind: "doc",
    title: "Comments",
    onNavigate: navigateToPlace,
    onCommentsChange(comments) {
      const next = openCounts(comments);
      for (const path of new Set([...counts.keys(), ...next.keys()])) {
        if (counts.get(path) !== next.get(path)) updateCount(path, next.get(path));
      }
      counts = next;
    },
  });

  els.navToggle.addEventListener("click", toggleNavigation);
  // Folder toggles do not bubble, so the tree listens in the capture phase.
  els.nav.addEventListener("toggle", rememberFolderToggle, { capture: true });
  els.outlineToggle.addEventListener("click", () => {
    const open = !els.outline.classList.contains("smd-outline-open");
    setOutlineOpen(open);
    if (open) els.outline.scrollIntoView({ block: "start" });
  });
  els.outline.addEventListener("click", followOutlineLink);
  window.addEventListener("popstate", () => {
    // The browser also fires popstate when only the fragment changes, so a
    // same-document fragment must scroll instead of refetching the document.
    if (location.pathname.replace(/^\/+/, "") === reader.currentPath && location.search === reader.currentSearch) {
      scrollToFragment(location.hash);
      return;
    }

    showDocument(location.pathname + location.search + location.hash, { push: false });
  });
  window.addEventListener("beforeunload", warnAboutUnsavedComments);
  window.addEventListener("hashchange", () => scrollToFragment(location.hash));
  document.addEventListener("click", interceptDocumentLink);
  els.doc.addEventListener("mousedown", holdLineNumberPress);
  els.doc.addEventListener("click", pickLine);
  initPanelResize();
  loadChanges();
  await showDocument(location.pathname + location.search + location.hash, { push: false });
  connectUpdates();
}

function connectUpdates() {
  const events = new EventSource("/_show-me/events");
  const update = liveUpdates(async (kind) => {
    if (kind === "comments") {
      await reader.feedback?.refresh();
      return;
    }

    await navigation;
    const token = reader.token;
    const url = new URL(location.href);
    const [inventory, head] = await Promise.all([
      fetchTree(),
      fetch(rawHref(url.pathname), { method: "HEAD", cache: "no-store" }).catch(() => null),
    ]);
    if (token !== reader.token) return;
    if (inventory && (inventory.paths.length !== reader.paths.length || inventory.paths.some((p, i) => reader.paths[i] !== p))) {
      reader.paths = inventory.paths;
      renderTree(true);
    }

    const version = head?.headers.get("X-Show-Me-Version");
    if (head && (head.ok || head.status === 404) && version !== reader.version) {
      await showDocument(url.href, { push: false, refresh: true });
    } else {
      // Quotes in other files may have become outdated.
      await reader.feedback?.refresh();
    }
  });
  events.onmessage = (event) => void update(event.data);
}

let navigation: Promise<void> | undefined;

// --- document loading ---

type ViewOptions = { push: boolean; refresh?: boolean; onFrameLoad?: (frame: HTMLIFrameElement) => void };

function showDocument(target: string, options: ViewOptions): Promise<void> {
  navigation = displayDocument(new URL(target, location.href), options);
  return navigation;
}

function resetViewer() {
  clearLinePick();
  reader.feedback?.setTargets([]);
  els.doc.replaceChildren();
  delete els.doc.dataset.view;
  els.outlineList.replaceChildren();
  els.outline.hidden = true;
  els.outlineToggle.hidden = true;
}

async function displayDocument(url: URL, { push, refresh, onFrameLoad }: ViewOptions): Promise<void> {
  const token = (reader.token += 1);
  const abort = new AbortController();
  if (!refresh) {
    reader.abort?.abort();
    reader.abort = abort;
    resetViewer();
    reader.feedback?.setFileSource(null);
    setOutlineOpen(false);
    setState("loading", "Loading this file…");
  }
  const inventoryRequest = refresh ? null : fetchTree();

  let content: LoadedFile;
  try {
    content = await loadFile(url, abort.signal);
  } catch (error) {
    if (refresh || token !== reader.token || isAbortError(error)) return;
    setState("error", "This file could not be loaded. Reload to try again.");
    return;
  }
  if (token !== reader.token) return;
  const inventory = await inventoryRequest;
  if (token !== reader.token) return;
  if (inventory) {
    reader.root = inventory.root;
    reader.paths = inventory.paths;
  }

  if (refresh && content.status !== 200 && content.status !== 404) return;
  const scroll = refresh ? { x: window.scrollX, y: window.scrollY, left: els.doc.querySelector(".smd-text")?.scrollLeft ?? 0 } : null;
  if (refresh && content.view === "html") {
    const previous = els.doc.querySelector("iframe")?.contentDocument;
    if (previous) {
      const slide = previous.querySelector("#slides > section:not([hidden])");
      url.hash = slide?.id || previous.location.hash;
      const x = previous.defaultView?.scrollX ?? 0;
      const y = previous.defaultView?.scrollY ?? 0;
      onFrameLoad = (frame) => frame.contentDocument?.defaultView?.scrollTo(x, y);
    }
  }

  if (refresh) {
    reader.abort?.abort();
    reader.abort = abort;
    resetViewer();
  }
  reader.version = content.version;
  if (content.status !== 200) {
    const missing = content.status === 404;
    setState(missing ? "missing" : "error", missing ? "This file does not exist." : "This file could not be loaded. Reload to try again.");
    return;
  }
  reader.currentPath = url.pathname.replace(/^\/+/, "");
  reader.currentSearch = url.search;
  els.path.textContent = url.pathname;
  els.raw.href = rawHref(url.pathname);
  updateViewSwitch(url);
  document.title = `${fileName(url.pathname)} · ${reader.root.label}`;

  reader.feedback?.setFileSource({ kind: "doc", path: reader.currentPath });
  if (content.view !== "markdown") {
    renderFile(content, url, abort.signal, onFrameLoad);
    reader.feedback?.setTargets(content.view === "text" ? [lineTarget()] : []);
    setState(null, "");
    if (content.view === "text") void highlightElement(requireElement(els.doc, ".smd-text"), languageForPath(url.pathname), { signal: abort.signal });
  } else if (content.text.trim() === "") {
    setState("empty", "This document is empty.");
    reader.feedback?.setTargets([]);
  } else {
    await renderDocument(content.text, url, abort.signal);
    // Diagram rendering yields for the Mermaid import and each diagram, so a
    // navigation that started meanwhile owns the DOM now.
    if (token !== reader.token) return;
    setState(null, "");
    highlightCodeBlocks(abort.signal);
  }

  if (scroll) {
    window.scrollTo(scroll.x, scroll.y);
    const text = els.doc.querySelector(".smd-text");
    if (text) text.scrollLeft = scroll.left;
  } else {
    renderTree();
    if (push) history.pushState({}, "", url.pathname + url.search + url.hash);
    scrollToFragment(url.hash);
    closeNavigation();
  }
}

/**
 * Fetches what the viewer for this file needs and decides that viewer. Framed
 * and image kinds only need a HEAD answer; text-like kinds read the body, up to
 * the text size limit, and fall back to the information panel past it or when
 * the content turns out to be binary.
 */
async function loadFile(url: URL, signal: AbortSignal): Promise<LoadedFile> {
  const kind = fileKind(url.pathname);
  const source = wantsSource(url);
  const needsBody = kind === "markdown" || kind === "text" || kind === "unknown" || source;
  const response = await fetch(rawHref(url.pathname), {
    method: needsBody ? "GET" : "HEAD",
    cache: "no-store",
    signal,
  });
  const info: FileInfo = {
    status: response.status,
    version: response.headers.get("X-Show-Me-Version"),
    size: Number(response.headers.get("content-length") ?? Number.NaN),
    type: response.headers.get("content-type") ?? "",
  };
  if (!response.ok) {
    await response.body?.cancel();
    return info;
  }

  if (kind === "markdown" && !source) return { ...info, view: "markdown", text: await response.text() };
  if (!needsBody) return { ...info, view: kind === "binary" ? "info" : kind };
  if (info.size > TEXT_SIZE_LIMIT) {
    await response.body?.cancel();
    return { ...info, view: "info" };
  }

  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!looksLikeText(bytes)) return { ...info, view: "info" };
  return { ...info, view: "text", text: new TextDecoder().decode(bytes) };
}

async function renderDocument(text: string, documentUrl: URL, signal: AbortSignal): Promise<void> {
  const rendered = marked.parse(text, { gfm: true, async: false });
  els.doc.innerHTML = DOMPurify.sanitize(rendered, { USE_PROFILES: { html: true } });
  await mountDiagrams(els.doc, { signal });
  if (signal?.aborted) return;

  const headings = prepareHeadings();
  renderCallouts();
  detachRemoteImages(documentUrl);
  reader.feedback?.setTargets(buildSections());
  appendWidthHandle();
  renderOutline(headings);
}

// --- rendering ---

/** Give every heading a stable id and the anchor that shares its section. */
function prepareHeadings(): NodeListOf<HTMLElement> {
  const used = new Set<string>();
  const headings = els.doc.querySelectorAll<HTMLElement>(HEADING_SELECTOR);
  for (const heading of headings) {
    const base = slugify(heading.textContent) || "section";
    let id = base;
    let suffix = 1;
    while (used.has(id)) id = `${base}-${suffix++}`;
    used.add(id);
    heading.id = id;
    heading.append(sectionAnchor(id));
  }
  return headings;
}

function sectionAnchor(id: string): HTMLAnchorElement {
  const anchor = document.createElement("a");
  anchor.className = "smd-anchor";
  anchor.href = sectionHref(id);
  anchor.textContent = "#";
  anchor.setAttribute("aria-label", "Link to this section");
  return anchor;
}

/** Heading text without the section anchor, for comment labels and quotes. */
function headingLabel(heading: Element): string {
  const clone = heading.cloneNode(true) as Element;
  clone.querySelector(".smd-anchor")?.remove();
  return clone.textContent.trim();
}

function renderOutline(headings: NodeListOf<HTMLElement>): void {
  const parents: OutlineParent[] = [];
  for (const heading of headings) {
    const rank = Number(heading.tagName[1]);
    while (parents.length > 0 && parents[parents.length - 1].rank >= rank) parents.pop();

    const item = document.createElement("li");
    const link = document.createElement("a");
    link.href = sectionHref(heading.id);
    link.textContent = headingLabel(heading) || heading.id;
    item.append(link);

    const parent = parents.at(-1);
    if (parent && !parent.list) {
      parent.list = document.createElement("ul");
      parent.item.append(parent.list);
    }
    (parent?.list ?? els.outlineList).append(item);
    parents.push({ rank, item, list: null });
  }

  els.outline.hidden = headings.length === 0;
  els.outlineToggle.hidden = els.outline.hidden;
}

/**
 * Re-creates the width-handle strip at the article's right edge. It is rebuilt
 * after each render (buildSections replaces the article's children) and is
 * purely presentational — all interaction is handled by delegation.
 */
function appendWidthHandle(): void {
  els.doc.querySelector(".smd-width-handle")?.remove();
  const handle = document.createElement("div");
  handle.className = "smd-width-handle";
  handle.dataset.panel = "doc";
  handle.setAttribute("aria-hidden", "true");
  els.doc.append(handle);
}

/**
 * Mouse-drag resizing for the document column, the file tree and the outline.
 * Dragging a panel's strip changes its width variable live and persists the
 * result; saved widths are applied at startup.
 */
function initPanelResize(): void {
  // Filled for every panel by the loop below, before any drag reads it.
  const widths = {} as Record<Panel, number>;
  const applyWidth = (panel: Panel, rem: number) => {
    const { element, cssVar } = RESIZABLE_PANELS[panel];
    widths[panel] = rem;
    element.style.setProperty(cssVar, `${rem}rem`);
  };
  for (const panel of Object.keys(RESIZABLE_PANELS) as Panel[]) applyWidth(panel, loadPanelWidth(panel));

  document.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "touch") return;
    if (event.button !== 0) return;
    // Pointer events target elements, never text nodes.
    const handle = event.target as HTMLElement | null;
    if (!handle?.classList?.contains("smd-width-handle")) return;
    const panel = handle.dataset.panel;
    if (!isPanel(panel)) return;

    event.preventDefault();
    const remPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const startX = event.clientX;
    const startRem = widths[panel];
    const { direction } = RESIZABLE_PANELS[panel];
    handle.classList.add("smd-width-drag");

    // Window-level listeners keep the drag alive regardless of capture support.
    const onMove = (moveEvent: PointerEvent) => {
      const deltaRem = (direction * (moveEvent.clientX - startX)) / remPx;
      applyWidth(panel, clampPanelWidth(panel, startRem + deltaRem));
    };
    const onEnd = () => {
      handle.classList.remove("smd-width-drag");
      savePanelWidth(panel, widths[panel]);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd, { once: true });
    window.addEventListener("pointercancel", onEnd, { once: true });
  });
}

function setOutlineOpen(open: boolean): void {
  els.outline.classList.toggle("smd-outline-open", open);
  els.outlineToggle.setAttribute("aria-expanded", String(open));
}

function followOutlineLink(event: MouseEvent): void {
  if (!isPlainClick(event) || els.outlineToggle.getClientRects().length === 0) return;
  const link = (event.target as Element).closest?.<HTMLAnchorElement>("a[href]");
  const heading = link && fragmentTarget(link.hash);
  if (!heading) return;

  // Move focus out of the disclosure while leaving the native fragment jump intact.
  setOutlineOpen(false);
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}

function renderCallouts(): void {
  for (const quote of els.doc.querySelectorAll("blockquote")) {
    const first = quote.querySelector("p");
    const match = first?.textContent.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/i);
    if (!first || !match) continue;

    const kind = match[1].toUpperCase();
    first.textContent = first.textContent.slice(match[0].length);
    quote.classList.add("smd-callout", `smd-callout-${kind.toLowerCase()}`);

    const label = document.createElement("p");
    label.className = "smd-callout-label";
    label.textContent = `${kind[0]}${kind.slice(1).toLowerCase()}`;
    quote.prepend(label);
  }
}

function detachRemoteImages(documentUrl: URL): void {
  for (const image of els.doc.querySelectorAll("img")) {
    const source = image.getAttribute("src") ?? "";
    let resolved: URL | null = null;
    try {
      resolved = new URL(source, documentUrl);
    } catch {
      resolved = null;
    }
    if (resolved && resolved.origin === location.origin) continue;

    const note = document.createElement("span");
    note.className = "smd-remote-image";
    note.append("External image not loaded: ");
    if (resolved && /^https?:$/.test(resolved.protocol)) {
      const link = document.createElement("a");
      link.href = resolved.href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = image.getAttribute("alt") || resolved.href;
      note.append(link);
    } else {
      note.append(image.getAttribute("alt") || source);
    }
    image.replaceWith(note);
  }
}

/**
 * Wrap the rendered document into one section per heading and register each as a
 * comment target, so whole-section and passage comments share one identity.
 */
function buildSections(): FeedbackTarget[] {
  const targets: FeedbackTarget[] = [];
  const fragment = document.createDocumentFragment();
  let section: HTMLElement | null = null;

  for (const node of [...els.doc.childNodes]) {
    const isHeading = node.nodeType === 1 && HEADING_PATTERN.test(node.nodeName);
    if (isHeading || !section) {
      section = document.createElement("section");
      section.className = "smd-section";
      fragment.append(section);

      if (isHeading) {
        const heading = node as Element;
        const label = headingLabel(heading);
        section.dataset.targetId = heading.id;
        targets.push({ id: heading.id, label, sourceId: reader.currentPath, element: section });
      }
    }
    section.append(node);
  }

  els.doc.replaceChildren(fragment);
  return targets;
}

/**
 * Colours the fenced code blocks of the rendered document. Blocks colour
 * independently and in the background, so reading never waits on them.
 */
function highlightCodeBlocks(signal: AbortSignal): void {
  for (const code of els.doc.querySelectorAll("pre > code")) {
    const language = languageForCode(code);
    if (language) void highlightElement(code, language, { signal });
  }
}

/** Renders every non-Markdown viewer into the document area. */
function renderFile(
  content: LoadedFile,
  url: URL,
  signal: AbortSignal,
  onFrameLoad?: (frame: HTMLIFrameElement) => void,
): void {
  els.doc.dataset.view = content.view;
  const raw = rawHref(url.pathname);

  if (content.view === "html" || content.view === "pdf") {
    const frame = document.createElement("iframe");
    frame.className = "smd-frame";
    frame.title = fileName(url.pathname);
    if (content.view === "html" && reader.feedback) {
      watchArtifactFrame(frame, url.pathname, reader.feedback, signal, interceptFrameLink);
      if (onFrameLoad) frame.addEventListener("load", () => onFrameLoad(frame), { once: true, signal });
    }
    frame.src = raw + url.hash;
    els.doc.append(frame);
    return;
  }

  if (content.view === "image") {
    const image = document.createElement("img");
    image.className = "smd-image";
    image.src = raw;
    image.alt = fileName(url.pathname);
    els.doc.append(image);
    return;
  }

  if (content.view === "text") {
    els.doc.append(renderText(content.text));
    appendWidthHandle();
    return;
  }

  els.doc.append(renderInfo(content, url));
}

/** Plain text with line numbers drawn by CSS, so copying a selection skips them. */
function renderText(text: string): HTMLPreElement {
  const pre = document.createElement("pre");
  pre.className = "smd-text";
  const code = document.createElement("code");
  const lines = text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n");
  for (const [index, line] of lines.entries()) {
    const row = document.createElement("span");
    row.className = "smd-text-line";
    row.dataset.line = String(index + 1);
    row.textContent = `${line}\n`;
    code.append(row);
  }
  pre.append(code);
  return pre;
}

function renderInfo(content: FileInfo, url: URL): HTMLDivElement {
  const panel = document.createElement("div");
  panel.className = "smd-info";

  const title = document.createElement("p");
  title.className = "smd-info-name";
  title.textContent = fileName(url.pathname);

  const details = document.createElement("dl");
  const rows: [string, string][] = [
    ["Size", Number.isFinite(content.size) ? formatSize(content.size) : "Unknown"],
    ["Type", content.type.split(";")[0] || "Unknown"],
  ];
  for (const [label, value] of rows) {
    const term = document.createElement("dt");
    term.textContent = label;
    const description = document.createElement("dd");
    description.textContent = value;
    details.append(term, description);
  }

  const actions = document.createElement("p");
  actions.className = "smd-info-actions";
  const open = document.createElement("a");
  open.className = "smd-btn";
  open.href = rawHref(url.pathname);
  open.target = "_blank";
  open.rel = "noopener";
  open.textContent = "Open raw";
  const download = document.createElement("a");
  download.className = "smd-btn";
  download.href = rawHref(url.pathname);
  download.download = fileName(url.pathname);
  download.textContent = "Download";
  actions.append(open, download);

  panel.append(title, details, actions);
  return panel;
}

// --- file tree ---

function updateCount(path: string, count: number | undefined): void {
  const label = countLabels.get(path);
  if (!label) return;
  label.hidden = !count;
  label.textContent = count ? String(count) : "";
  label.title = count ? `${count} open comment${count === 1 ? "" : "s"}` : "";
  label.setAttribute("aria-label", label.title);
}

function renderTree(preserveFolders = false): void {
  const { files } = reader.changes;
  const changed = changesByPath(files);
  const filtered = isFiltering();
  const paths = filtered ? visiblePaths(reader.paths, files, true) : reader.paths;
  const view: TreeView = { changed, folderCounts: folderChangeCounts(files), filtered };

  const tree: TreeNode = { folders: new Map(), files: [] };
  for (const documentPath of paths) {
    const parts = documentPath.split("/");
    let node = tree;
    for (const part of parts.slice(0, -1)) {
      let folder = node.folders.get(part);
      if (!folder) {
        folder = { folders: new Map(), files: [] };
        node.folders.set(part, folder);
      }
      node = folder;
    }
    node.files.push({ name: parts[parts.length - 1], path: documentPath });
  }

  if (!preserveFolders) syncOpenFolders();
  els.tree.replaceChildren();
  countLabels.clear();
  if (paths.length === 0) {
    const empty = document.createElement("p");
    empty.className = "smd-nav-empty";
    empty.textContent = filtered ? "No changed files." : "No files found.";
    els.tree.append(empty);
    return;
  }
  els.tree.append(renderTreeLevel(tree, "", view));
}

function renderTreeLevel(node: TreeNode, prefix: string, view: TreeView): HTMLUListElement {
  const list = document.createElement("ul");

  for (const [name, child] of [...node.folders].sort(([left], [right]) => (left < right ? -1 : 1))) {
    const folderPath = prefix === "" ? name : `${prefix}/${name}`;
    const item = document.createElement("li");
    const details = document.createElement("details");
    details.dataset.folder = folderPath;
    // The filtered view opens every folder, since it only holds changed files.
    details.open = view.filtered || reader.openFolders.has(folderPath);
    const summary = document.createElement("summary");
    summary.textContent = `${name}/`;
    const count = view.folderCounts.get(folderPath);
    if (count) {
      const dot = document.createElement("span");
      dot.className = "smd-folder-mark";
      const text = `${count} changed ${count === 1 ? "file" : "files"}`;
      dot.title = text;
      dot.setAttribute("role", "img");
      dot.setAttribute("aria-label", text);
      summary.append(dot);
    }
    details.append(summary, renderTreeLevel(child, folderPath, view));
    item.append(details);
    list.append(item);
  }

  for (const file of [...node.files].sort((left, right) => (left.name < right.name ? -1 : 1))) {
    const item = document.createElement("li");
    const change = view.changed.get(file.path);
    // A removed file has no content to open.
    const removed = change?.status === "removed";
    const link = document.createElement(removed ? "span" : "a");
    if (removed) link.className = "smd-removed";
    else (link as HTMLAnchorElement).href = `/${file.path.split("/").map(encodeURIComponent).join("/")}`;
    const marker = document.createElement("span");
    marker.className = "smd-kind";
    marker.setAttribute("aria-hidden", "true");
    marker.textContent = kindMarker(fileKind(file.path));
    const name = document.createElement("span");
    name.className = "smd-file-name";
    name.textContent = file.name;
    link.append(marker, name);
    if (!removed) {
      const badge = document.createElement("span");
      badge.className = "smd-open-count";
      badge.setAttribute("role", "img");
      countLabels.set(file.path, badge);
      updateCount(file.path, counts.get(file.path));
      link.append(badge);
    }
    if (change) {
      const { letter } = statusMark(change.status);
      const mark = document.createElement("span");
      mark.className = "smd-status";
      mark.dataset.status = change.status;
      mark.textContent = letter;
      mark.setAttribute("role", "img");
      mark.setAttribute("aria-label", changeLabel(change));
      link.title = changeLabel(change);
      link.append(mark);
    }
    if (!removed && (link as HTMLAnchorElement).pathname === "/" + reader.currentPath) link.setAttribute("aria-current", "page");
    item.append(link);
    list.append(item);
  }

  return list;
}

/** Opens the current document's folders and forgets remembered folders gone from the inventory. */
function syncOpenFolders(): void {
  const folders = new Set(reader.paths.flatMap(folderAncestors));
  for (const folder of folderAncestors(reader.currentPath)) reader.openFolders.add(folder);
  for (const folder of reader.openFolders) {
    if (!folders.has(folder)) reader.openFolders.delete(folder);
  }
  saveOpenFolders(reader.root.id, reader.openFolders);
}

function rememberFolderToggle(event: Event): void {
  // Only folder details carry a folder name; other toggles stop at the check below.
  const details = event.target as HTMLDetailsElement;
  const folder = details.dataset?.folder;
  if (folder === undefined) return;
  // The filtered view opens folders on its own, which is not the reader's choice.
  if (isFiltering()) return;

  if (details.open) reader.openFolders.add(folder);
  else reader.openFolders.delete(folder);
  saveOpenFolders(reader.root.id, reader.openFolders);
}

// --- changed files ---

function initChangesToolbar(): void {
  for (const scope of SCOPES) els.changesScope.add(new Option(scope.label, scope.id));
  els.changesToggle.setAttribute("aria-pressed", String(reader.changePrefs.changedOnly));
  els.changesScope.value = reader.changePrefs.scope;

  els.changesToggle.addEventListener("click", () => {
    reader.changePrefs.changedOnly = !reader.changePrefs.changedOnly;
    els.changesToggle.setAttribute("aria-pressed", String(reader.changePrefs.changedOnly));
    saveChangePrefs(reader.root.id, reader.changePrefs);
    renderTree();
  });
  els.changesScope.addEventListener("change", () => {
    // The selector only offers the ids of SCOPES.
    reader.changePrefs.scope = els.changesScope.value as Scope;
    saveChangePrefs(reader.root.id, reader.changePrefs);
    loadChanges();
  });
  els.changesRefresh.addEventListener("click", loadChanges);
}

/** Whether the tree is limited to changed files: the toggle is on and the changes were read. */
function isFiltering(): boolean {
  const { available, error } = reader.changes;
  return reader.changePrefs.changedOnly && available && error === "";
}

/** Fetches the changes of the selected set and redraws the toolbar and tree. */
async function loadChanges(): Promise<void> {
  const token = ++reader.changesToken;
  const result = await fetchChanges(reader.changePrefs.scope);
  if (token !== reader.changesToken) return;

  reader.changes = result.ok
    ? { available: result.available, files: result.files, error: "" }
    : { available: true, files: [], error: result.error };
  els.changes.hidden = !reader.changes.available;
  els.changesError.hidden = reader.changes.error === "";
  els.changesError.textContent = reader.changes.error;
  // Only a successful read of changes limits the tree to them.
  renderTree();
}

async function fetchChanges(scope: Scope): Promise<ChangesResult> {
  try {
    const response = await fetch(`${CHANGES_ENDPOINT}?scope=${encodeURIComponent(scope)}`, { cache: "no-store" });
    if (!response.ok) return { ok: false, error: "Changes could not be loaded. Refresh to try again." };
    const body = await response.json();
    if (!body.available) return { ok: true, available: false, files: [] };
    if (!Array.isArray(body.files)) throw new Error("malformed");
    return { ok: true, available: true, files: body.files };
  } catch {
    return { ok: false, error: "Changes could not be loaded. Refresh to try again." };
  }
}

function toggleNavigation(): void {
  const open = els.nav.classList.toggle("smd-nav-open");
  els.navToggle.setAttribute("aria-expanded", String(open));
}

function closeNavigation(): void {
  els.nav.classList.remove("smd-nav-open");
  els.navToggle.setAttribute("aria-expanded", "false");
}

// --- navigation ---

function interceptDocumentLink(event: MouseEvent): void {
  if (!isPlainClick(event)) return;

  const url = readerLink(event.target, location.href);
  if (!url) return;

  // A fragment in this same document is plain anchor navigation: the browser
  // updates the URL and scrolls, so there is nothing to fetch or re-render.
  if (url.hash !== "" && url.pathname === location.pathname) return;

  event.preventDefault();
  showDocument(url.pathname + url.search + url.hash, { push: true });
}

/** Keep local file links in the shell, while fragment links stay inside the artifact. */
function interceptFrameLink(event: MouseEvent, frameDocument: Document): void {
  if (!isPlainClick(event)) return;

  const url = readerLink(event.target, frameDocument.baseURI);
  if (!url) return;
  if (url.hash !== "" && url.pathname === frameDocument.location.pathname) return;

  event.preventDefault();
  showDocument(url.pathname + url.search + url.hash, { push: true });
}

/**
 * The URL a clicked link should open in the reader, or null when the browser
 * should follow it itself: other origins, new tabs, downloads, raw views,
 * directory indexes, and the reserved namespace.
 */
function readerLink(target: EventTarget | null, base: string): URL | null {
  // Click targets are elements; the optional call still guards anything else.
  const anchor = (target as Element | null)?.closest?.<HTMLAnchorElement>("a[href]");
  if (!anchor || anchor.target === "_blank" || anchor.hasAttribute("download")) return null;

  const url = new URL(anchor.getAttribute("href")!, base);
  if (url.origin !== location.origin) return null;
  if (url.pathname.endsWith("/") || url.pathname.startsWith(RESERVED_PREFIX)) return null;
  if (url.searchParams.get("raw") === "1") return null;
  return url;
}

async function navigateToPlace({ sourceId, sourceKind, targetId, target }: FeedbackPlace): Promise<void> {
  // Artifact paths are decoded on disk; reader file and source-view paths are already URL encoded.
  const path = sourceKind === "artifact" ? sourceId.split("/").map(encodeURIComponent).join("/") : sourceId;
  const search = target.kind === "lines" && hasSourceView(`/${path}`) ? "?view=source" : "";
  const fragment = targetId === "" ? "" : `#${encodeURIComponent(targetId)}`;

  const shownTarget = sourceKind === "artifact" ? reader.feedback?.artifactElement(sourceId, targetId) : null;
  if (shownTarget) {
    shownTarget.scrollIntoView({ block: "start", behavior: reader.reducedMotion ? "auto" : "smooth" });
  } else if (path !== reader.currentPath || search !== reader.currentSearch) {
    await showDocument(`/${path}${search}${fragment}`, {
      push: true,
      onFrameLoad: sourceKind === "artifact" && targetId ? (frame) => {
        // A loaded frame does not guarantee the artifact revealed the requested anchor.
        const destination = frame.contentDocument?.getElementById(targetId);
        if (destination?.getClientRects().length && reader.feedback?.isPersistent()) reader.feedback.closeDrawer();
      } : undefined,
    });
  } else if (targetId !== "") {
    findSection(targetId)?.scrollIntoView({ block: "start", behavior: reader.reducedMotion ? "auto" : "smooth" });
  }
  if (target.kind === "lines" && path === reader.currentPath) showLines(target.start, target.end);
}

function findSection(targetId: string): HTMLElement | undefined {
  return [...els.doc.querySelectorAll<HTMLElement>("[data-target-id]")].find(
    (section) => section.dataset.targetId === targetId,
  );
}

function scrollToFragment(hash: string): void {
  for (const linked of els.doc.querySelectorAll(".smd-linked")) linked.classList.remove("smd-linked");
  els.outlineList.querySelector('[aria-current="location"]')?.removeAttribute("aria-current");

  const target = fragmentTarget(hash);
  if (!target) return;

  target.scrollIntoView({ block: "start" });
  target.classList.add("smd-linked");
  const link = els.outlineList.querySelector(`a[href="${sectionHref(target.id)}"]`);
  link?.setAttribute("aria-current", "location");
}

function fragmentTarget(hash: string): HTMLElement | null {
  if (!hash || hash === "#") return null;

  let id: string;
  try {
    id = decodeURIComponent(hash.slice(1));
  } catch {
    return null;
  }

  const selector = `#${CSS.escape(id)}`;
  return els.doc.querySelector<HTMLElement>(`:is(${HEADING_SELECTOR})${selector}`)
    ?? els.doc.querySelector<HTMLElement>(selector);
}

function warnAboutUnsavedComments(event: BeforeUnloadEvent): void {
  if (!reader.feedback || reader.feedback.isPersistent()) return;
  event.preventDefault();
  event.returnValue = "";
}

// --- comments ---

/** The text view as one line target: a selected passage there becomes a comment on its lines. */
function lineTarget(): FeedbackTarget {
  return {
    id: reader.currentPath,
    label: reader.currentPath,
    sourceId: reader.currentPath,
    element: requireElement(els.doc, ".smd-text"),
    lineOf: lineOfNode,
  };
}

/** The 1-based line holding a selection endpoint, from the row it sits in. */
function lineOfNode(node: Node, offset: number): number | null {
  const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  let row = element?.closest<HTMLElement>(TEXT_ROW_SELECTOR) ?? null;

  // An endpoint between rows sits on their container, with the row as its child.
  if (!row && node.nodeType === Node.ELEMENT_NODE) {
    const child = node.childNodes[offset] ?? node.lastChild;
    if (child instanceof Element) row = child.closest<HTMLElement>(TEXT_ROW_SELECTOR) ?? child.querySelector<HTMLElement>(TEXT_ROW_SELECTOR);
  }
  return row ? Number(row.dataset.line) : null;
}

/** Keeps a press on a line number from moving the caret or extending a selection, which shift-click would do. */
function holdLineNumberPress(event: MouseEvent): void {
  if (lineNumberRow(event)) event.preventDefault();
}

/** A click on a line number picks that line; shift-click extends the pick to a range. */
function pickLine(event: MouseEvent): void {
  const row = lineNumberRow(event);
  if (!row) {
    clearLinePick();
    return;
  }

  // The press kept any selected text; a picked line replaces it.
  window.getSelection()?.removeAllRanges();
  const line = Number(row.dataset.line);
  const anchor = event.shiftKey && reader.linePick ? reader.linePick.anchor : line;
  setLinePick(anchor, line);
}

/** Marks the picked lines and offers a comment on them, with the Comment button beside the last one. */
function setLinePick(anchor: number, line: number): void {
  const rows = textRows();
  const start = Math.min(anchor, line);
  const end = Math.max(anchor, line);
  const token = (reader.linePicks += 1);
  reader.linePick = { anchor, start, end, token };
  markLines(rows, start, end, "smd-line-picked");

  const last = rows[end - 1].getBoundingClientRect();
  const gutter = gutterWidth(rows[end - 1]);
  const draft: CommentDraft = {
    source: { kind: "doc", path: reader.currentPath },
    target: { kind: "lines", start, end },
    quote: rows.slice(start - 1, end).map(rowText).join("\n"),
    prefix: "",
    suffix: "",
  };
  // The pick ends with its comment; a newer pick owns the marks by then.
  reader.feedback?.offerComment(draft, new DOMRect(last.left + gutter, last.top, last.width - gutter, last.height), () => {
    if (reader.linePick?.token !== token) return;
    reader.linePick = null;
    markLines(textRows(), 0, -1, "smd-line-picked");
  });
}

function clearLinePick(): void {
  if (!reader.linePick) return;
  reader.feedback?.dismissOffer();
  reader.linePick = null;
  markLines(textRows(), 0, -1, "smd-line-picked");
}

/** Scrolls to a line range of the text view and marks it, for a comment opened from the drawer. */
function showLines(start: number, end: number): void {
  const rows = textRows();
  const first = rows[start - 1];
  if (!first) return;
  markLines(rows, start, end, "smd-line-linked");
  first.scrollIntoView({ block: "center", behavior: reader.reducedMotion ? "auto" : "smooth" });
}

/** The text row whose line number the event hit, or null for a press on the code itself. */
function lineNumberRow(event: MouseEvent): HTMLElement | null {
  if (event.button !== 0) return null;
  // Mouse events target elements, never text nodes.
  const row = (event.target as Element | null)?.closest?.<HTMLElement>(TEXT_ROW_SELECTOR);
  if (!row) return null;
  return event.clientX - row.getBoundingClientRect().left <= gutterWidth(row) ? row : null;
}

/** Width of a row's line number column, drawn by its `::before`. */
function gutterWidth(row: Element): number {
  const gutter = getComputedStyle(row, "::before");
  return parseFloat(gutter.width) + parseFloat(gutter.marginRight);
}

function textRows(): HTMLElement[] {
  return [...els.doc.querySelectorAll<HTMLElement>(TEXT_ROW_SELECTOR)];
}

/** Gives rows `start` to `end` (1-based, inclusive) the class and takes it from every other row. */
function markLines(rows: HTMLElement[], start: number, end: number, className: string): void {
  rows.forEach((row, index) => row.classList.toggle(className, index + 1 >= start && index + 1 <= end));
}

function rowText(row: Element): string {
  return (row.textContent ?? "").replace(/\n$/, "");
}

// --- source view ---

/** Whether the URL asks for the source of a Markdown or HTML file; other kinds ignore it. */
function wantsSource(url: URL): boolean {
  return url.searchParams.get("view") === "source" && hasSourceView(url.pathname);
}

function hasSourceView(pathname: string): boolean {
  const kind = fileKind(pathname);
  return kind === "markdown" || kind === "html";
}

/** Shows the Rendered / Source switch for Markdown and HTML files, marking the active view. */
function updateViewSwitch(url: URL): void {
  els.viewSwitch.hidden = !hasSourceView(url.pathname);
  const source = wantsSource(url);

  for (const link of els.viewLinks) {
    const target = new URL(url.pathname, location.origin);
    if (link.dataset.view === "source") target.searchParams.set("view", "source");
    link.href = target.pathname + target.search;

    if ((link.dataset.view === "source") === source) link.setAttribute("aria-current", "true");
    else link.removeAttribute("aria-current");
  }
}

// --- helpers ---

function isPlainClick(event: MouseEvent): boolean {
  return !event.defaultPrevented && event.button === 0
    && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

function sectionHref(id: string): string {
  return `#${encodeURIComponent(id)}`;
}

/** The tree endpoint's answer, or null when it failed or looks malformed. */
async function fetchTree(): Promise<Inventory | null> {
  try {
    const response = await fetch(TREE_ENDPOINT, { cache: "no-store" });
    if (!response.ok) return null;
    const inventory = await response.json();
    if (!inventory?.root?.id || !Array.isArray(inventory.paths)) return null;
    return inventory;
  } catch {
    return null;
  }
}

function setState(kind: string | null, message: string): void {
  els.state.dataset.kind = kind ?? "";
  els.state.textContent = message;
  els.state.hidden = message === "";
}

function rawHref(pathname: string): string {
  return `${pathname}?raw=1`;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

function fileName(pathname: string): string {
  return pathname.split("/").pop() || "/";
}

function slugify(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
}

function isPanel(name: string | undefined): name is Panel {
  return name !== undefined && Object.hasOwn(RESIZABLE_PANELS, name);
}

/** True for the rejection of an aborted fetch, whatever object carries it. */
function isAbortError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "name" in error && error.name === "AbortError";
}
