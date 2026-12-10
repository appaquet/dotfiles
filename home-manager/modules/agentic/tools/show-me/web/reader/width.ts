/**
 * Resizable panel widths for the docs reader.
 *
 * The reader lets the document column, the file tree and the outline be
 * resized by dragging; this module owns each panel's bounds, the clamp, and
 * localStorage persistence. Widths are in rem.
 */

import type { StorageLike } from "../storage.ts";

/** A resizable panel of the reader. */
export type Panel = "doc" | "tree" | "outline";

type PanelWidth = { key: string; defaultRem: number; minRem: number; maxRem: number };

const PANEL_WIDTHS: Record<Panel, PanelWidth> = {
  doc: { key: "show-me:doc-width", defaultRem: 64, minRem: 40, maxRem: 100 },
  tree: { key: "show-me:tree-width", defaultRem: 17, minRem: 12, maxRem: 32 },
  outline: { key: "show-me:outline-width", defaultRem: 13, minRem: 10, maxRem: 28 },
};

/** Clamps a panel width to the panel's range, falling back to its default. */
export function clampPanelWidth(panel: Panel, width: number | undefined): number {
  const { defaultRem, minRem, maxRem } = PANEL_WIDTHS[panel];
  if (width === undefined || !Number.isFinite(width)) return defaultRem;
  return Math.min(maxRem, Math.max(minRem, width));
}

/** Reads a panel's persisted width, falling back to its default when unusable. */
export function loadPanelWidth(panel: Panel, storage: StorageLike | null | undefined = globalThis.localStorage): number {
  try {
    const raw = storage?.getItem?.(PANEL_WIDTHS[panel].key);
    if (raw == null) return PANEL_WIDTHS[panel].defaultRem;
    return clampPanelWidth(panel, Number.parseFloat(raw));
  } catch {
    return PANEL_WIDTHS[panel].defaultRem;
  }
}

/** Persists a panel's width, clamping before writing. Returns success. */
export function savePanelWidth(
  panel: Panel,
  width: number,
  storage: StorageLike | null | undefined = globalThis.localStorage,
): boolean {
  if (typeof storage?.setItem !== "function") return false;
  try {
    storage.setItem(PANEL_WIDTHS[panel].key, String(clampPanelWidth(panel, width)));
    return true;
  } catch {
    return false;
  }
}
