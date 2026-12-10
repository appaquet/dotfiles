/**
 * DOM lookups shared by the reader and the comment component.
 */

/**
 * First element under `root` matching `selector`. For markup the module owns,
 * where a missing element is a bug: it throws instead of returning null.
 */
export function requireElement<T extends Element = HTMLElement>(root: ParentNode, selector: string): T {
  const found = root.querySelector<T>(selector);
  if (!found) throw new Error(`Missing element: ${selector}`);
  return found;
}
