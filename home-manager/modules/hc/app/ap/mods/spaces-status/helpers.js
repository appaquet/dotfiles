// A space's helper terminals: background terminals started with `hc run` that belong to the space
// but have no pane (show-me servers, dev servers, sub-agents). Herdr's agents list only nests the
// helpers of a terminal that is running an agent, so helpers of a plain shell show nowhere; the
// sidebar's helpers icon lists them all from here.

// The terminals of `terms` (a space's live terminals, from `spaceTerminals`) that no pane shows,
// in the same order.
export function spaceHelpers(terms, panes) {
  const shown = new Set(panes.map((pane) => pane.terminal).filter(Boolean));
  return terms.filter((term) => !shown.has(term.address));
}
