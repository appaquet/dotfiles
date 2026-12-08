// Space tickets as the sidebar keeps them: one URL per space in shared state (the ticket dialog,
// `ticket` mod, writes them). This module decides which saved tickets belong to closed spaces. It
// imports nothing, so it runs under bun.

/** Shared-state key of the saved tickets: `{ [spaceId]: url }`. */
export const TICKETS_KEY = "space.tickets";

/**
 * Ids of saved tickets whose space is gone: not in `spaces()` while its machine's layout is loaded
 * (`machines()` as `layouts`). A space on an unreachable machine keeps its ticket.
 */
export function staleTickets({ saved, spaces, layouts }) {
  const ids = new Set(spaces.map((s) => s.id));
  const loaded = (machine) => layouts.some((l) => l.name === machine && l.layout === "ready");
  return Object.keys(saved ?? {}).filter((id) => !ids.has(id) && loaded(machineOf(id)));
}

// A remote space's id starts with its machine (`deskapp/sp…`); a local one has no machine.
function machineOf(spaceId) {
  const slash = spaceId.indexOf("/");
  return slash < 0 ? null : spaceId.slice(0, slash);
}
