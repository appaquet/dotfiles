// Spaces `jjwh` asked the window to show: it labels one terminal of the space `ap.show=1`
// through hc, from whichever machine it runs on. This module picks those asks out of the
// terminal list. It imports nothing, so it runs under bun.

/** Label a terminal carries while its space is waiting to be shown. */
export const SHOW_LABEL = "ap.show";

/**
 * Live terminals asking to show their space, as `[{ address, space }]` in list order. An ask
 * whose space the window has not adopted yet (not in `spaces()`) is left for a later look.
 */
export function spacesToShow({ terminals, spaces }) {
  const ids = new Set(spaces.map((s) => s.id));
  return terminals
    .filter((t) => t.state === "live" && t.labels?.[SHOW_LABEL])
    .map((t) => ({ address: t.address, space: spaceOf(t) }))
    .filter((ask) => ask.space && ids.has(ask.space));
}

// The window's id for a terminal's space: labels hold the id on the terminal's own machine,
// while the window prefixes remote ones with the machine (`deskapp/sp…`), as addresses are.
function spaceOf(term) {
  const id = term.labels?.["herdr.space"];
  if (!id) return null;

  const slash = term.address.indexOf("/");
  return slash < 0 ? id : `${term.address.slice(0, slash + 1)}${id}`;
}
