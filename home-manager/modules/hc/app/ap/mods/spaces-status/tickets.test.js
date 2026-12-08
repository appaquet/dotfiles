// Unit suite for forgetting the tickets of closed spaces.

import { describe, expect, test } from "bun:test";
import { staleTickets } from "./tickets.js";

const SPACE = "deskapp/spc43ebd004878546ced32920248c23418";
const OTHER = "deskapp/sp6cb0083b5b454ecea6cdc4fb5403c623";
const EXAPP = "exapp/spfb13e68f10be07d14c400aee3ee1bf06";
const LOCAL = "spclocal";
const LINK = "https://github.com/acme/api/issues/42";

// A sidebar where the local machine, deskapp and exapp are loaded, with one ticket per space.
const world = (over = {}) => ({
  saved: { [SPACE]: LINK, [OTHER]: LINK, [EXAPP]: LINK, [LOCAL]: LINK },
  spaces: [
    { id: SPACE, machine: "deskapp" },
    { id: OTHER, machine: "deskapp" },
    { id: EXAPP, machine: "exapp" },
    { id: LOCAL, machine: null },
  ],
  layouts: [
    { name: null, layout: "ready" },
    { name: "deskapp", layout: "ready" },
    { name: "exapp", layout: "ready" },
  ],
  ...over,
});

describe("staleTickets", () => {
  test("keeps every ticket whose space is open", () => {
    expect(staleTickets(world())).toEqual([]);
  });

  test("forgets remote and local spaces gone from a loaded machine", () => {
    const w = world();
    const open = w.spaces.filter((s) => s.id !== OTHER && s.id !== LOCAL);
    expect(staleTickets({ ...w, spaces: open })).toEqual([OTHER, LOCAL]);
  });

  test("keeps a gone space's ticket while its machine is not loaded", () => {
    const w = world();
    const open = w.spaces.filter((s) => s.machine !== "exapp");
    expect(staleTickets({ ...w, spaces: open, layouts: w.layouts.filter((l) => l.name !== "exapp") })).toEqual([]);
    expect(staleTickets({ ...w, spaces: open, layouts: [...w.layouts.filter((l) => l.name !== "exapp"), { name: "exapp", layout: "loading" }] })).toEqual([]);
  });

  test("nothing saved means nothing to forget", () => {
    expect(staleTickets(world({ saved: undefined }))).toEqual([]);
  });
});
