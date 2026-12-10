// A space's live terminals, and the workspace URL, ticket and show-me servers they advertise. A terminal
// belongs to a space through a `herdr.space` label, a pane of one of the space's tabs, or an hc
// child of either, so a server started in a helper terminal is found too. Callers read their live
// terminals, panes and spaces from `herdr` and pass them in, which keeps this module testable
// without the app.
// The same file lives in `spaces-status`: a mod cannot import from another mod's folder.

// Live terminals of a space, in this order: terminals labelled with `herdr.space`, the space's tab
// terminals, then their hc children. Remote terminals omit the `machine/` prefix in `herdr.space`,
// so restore it from `address`.
export function spaceTerminals(spaceId, { terminals, panes, spaces }) {
  const live = terminals.filter((term) => term.state === "live");
  const byAddress = new Map(live.map((term) => [term.address, term]));
  const space = spaces.find((s) => s.id === spaceId);
  const out = [];
  const seen = new Set();
  const add = (term) => {
    if (!term || seen.has(term.address)) return;
    seen.add(term.address);
    out.push(term);
  };

  for (const term of live) {
    if (termSpace(term) === spaceId) add(term);
  }

  // A tab the window made carries no `herdr.space`; its panes are what the app tracks natively.
  const tabs = new Set((space?.tabs ?? []).map((tab) => tab.id));
  for (const pane of panes) {
    if (!pane.terminal || !tabs.has(pane.tab)) continue;
    const term = byAddress.get(pane.terminal);
    if (!term || claimedElsewhere(term, spaceId)) continue;
    add(term);
  }

  // A server started in a helper terminal labels that child, not the tab terminal. A child that
  // opted into another space belongs there instead.
  for (let i = 0; i < out.length; i += 1) {
    for (const term of live) {
      if (term.parent !== out[i].address) continue;
      if (claimedElsewhere(term, spaceId)) continue;
      add(term);
    }
  }

  return out;
}

// The space's workspace URL: the first `space.url` label, set by AP's fish hook from the
// workspace's environment (hc/space-url.fish).
export function spaceUrl(terms) {
  return terms.map((term) => term.labels?.["space.url"]).find(Boolean) ?? null;
}

// The space's ticket: the first `space.ticket` label, set on every terminal of the space by the
// ticket dialog (`ticket` mod) or by an agent's `space-ticket set`.
export function spaceTicket(terms) {
  return terms.map((term) => term.labels?.["space.ticket"]).find(Boolean) ?? null;
}

// Live `show-me.<port>=<url>` labels belonging to a space, highest port first.
export function spaceShowMe(terms) {
  const out = [];
  for (const term of terms) {
    for (const [key, url] of Object.entries(term.labels ?? {})) {
      if (key.startsWith("show-me.") && url) {
        out.push({ address: term.address, key, port: Number(key.slice(8)) || 0, url });
      }
    }
  }
  return out.sort((a, b) => b.port - a.port);
}

export function showMeTip(entries) {
  const urls = entries.map((e) => e.url).join("\n");
  return entries.length > 1
    ? `Show-me (${entries.length})\n${urls}\nRight-click to clear`
    : `Show-me · ${urls}\nRight-click to clear`;
}

// The space a terminal claims through `herdr.space`, with the machine prefix restored.
function termSpace(term) {
  const raw = term.labels?.["herdr.space"];
  if (!raw) return null;
  if (raw.includes("/")) return raw;
  const slash = term.address.indexOf("/");
  return slash >= 0 ? `${term.address.slice(0, slash + 1)}${raw}` : raw;
}

// Whether the terminal opted into a different space, where it belongs instead of here.
function claimedElsewhere(term, spaceId) {
  const own = termSpace(term);
  return Boolean(own) && own !== spaceId;
}
