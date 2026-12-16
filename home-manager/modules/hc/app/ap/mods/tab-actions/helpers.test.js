// Unit suite for a space's helper terminals: the live terminals `spaceTerminals` finds for a space
// that have no pane. Only the modules under test and bun's runner are imported.

import { describe, expect, test } from "bun:test";
import { spaceTerminals } from "./show-me.js";
import { spaceHelpers } from "./helpers.js";

const MACHINE = "deskapp";
const SPACE = `${MACHINE}/spc43ebd004878546ced32920248c23418`;
const TAB = `${MACHINE}/tbf17f4921f10eef9e831e43003a81268e`;
const SERVER_TAB = `${MACHINE}/tb5a5f0c954401b2f78724755c71bffae0`;
const LOCAL_SPACE = "spfb13e68f10be07d14c400aee3ee1bf06";
const LOCAL_TAB = "tb7d1db7d8281ccbdb610b9efb058d67e5";

// One core terminal as `terminals()` describes it.
const term = (address, { parent = null, labels = null, state = "live" } = {}) => ({ address, parent, labels, state });
const pane = (tab, terminal) => ({ tab, terminal });
const space = (id, ...tabs) => ({ id, tabs: tabs.map((id) => ({ id })) });
const addresses = (terms) => terms.map((t) => t.address);
const helpersOf = (spaceId, data) => addresses(spaceHelpers(spaceTerminals(spaceId, data), data.panes));

// A space with an agent tab and a server tab. The agent pane terminal (t16j) started two show-me
// servers and a dev server; the dev server started its own watcher. The server tab runs a shell.
const space1 = () => ({
  spaces: [space(SPACE, TAB, SERVER_TAB)],
  panes: [pane(TAB, `${MACHINE}/t16j`), pane(SERVER_TAB, `${MACHINE}/t19b`)],
  terminals: [
    term(`${MACHINE}/t16j`),
    term(`${MACHINE}/t19b`),
    term(`${MACHINE}/t1fs`, { parent: `${MACHINE}/t16j`, labels: { "show-me.18605": "http://deskapp:18605/" } }),
    term(`${MACHINE}/t1ft`, { parent: `${MACHINE}/t16j` }),
    term(`${MACHINE}/t201`, { parent: `${MACHINE}/t16j` }),
    term(`${MACHINE}/t202`, { parent: `${MACHINE}/t201` }),
  ],
});

describe("spaceHelpers", () => {
  test("follows live membership when a helper joins, changes space or gets a pane", () => {
    const data = space1();
    const before = helpersOf(SPACE, data);
    const child = term(`${MACHINE}/t300`, { parent: `${MACHINE}/t201` });
    data.terminals.push(child);
    expect(helpersOf(SPACE, data)).toEqual([...before, child.address]);

    child.labels = { "herdr.space": LOCAL_SPACE };
    expect(helpersOf(SPACE, data)).toEqual(before);
    child.labels = null;
    data.panes.push(pane(TAB, child.address));
    expect(helpersOf(SPACE, data)).toEqual(before);
  });
  test("lists the paneless children and grandchildren of the space's pane terminals, never the panes", () => {
    expect(helpersOf(SPACE, space1())).toEqual([`${MACHINE}/t1fs`, `${MACHINE}/t1ft`, `${MACHINE}/t201`, `${MACHINE}/t202`]);
  });

  test("lists a helper whose parent is a plain shell pane", () => {
    const data = space1();
    data.terminals.push(term(`${MACHINE}/t1gd`, { parent: `${MACHINE}/t19b` }));

    expect(helpersOf(SPACE, data)).toEqual([`${MACHINE}/t1fs`, `${MACHINE}/t1ft`, `${MACHINE}/t201`, `${MACHINE}/t1gd`, `${MACHINE}/t202`]);
  });

  test("leaves out a helper that was given a pane", () => {
    const data = space1();
    data.panes.push(pane(TAB, `${MACHINE}/t1ft`));

    expect(helpersOf(SPACE, data)).toEqual([`${MACHINE}/t1fs`, `${MACHINE}/t201`, `${MACHINE}/t202`]);
  });

  test("leaves out ended helpers", () => {
    const data = space1();
    data.terminals.find((t) => t.address === `${MACHINE}/t1fs`).state = "finished";

    expect(helpersOf(SPACE, data)).toEqual([`${MACHINE}/t1ft`, `${MACHINE}/t201`, `${MACHINE}/t202`]);
  });

  test("leaves out a port-forward worker, which has no parent and no herdr.space label", () => {
    const data = space1();
    data.terminals.push(term("t80", { labels: { "ap.fwd.space": SPACE, "ap.fwd.spec": "8080:8080" } }));

    expect(helpersOf(SPACE, data)).toEqual([`${MACHINE}/t1fs`, `${MACHINE}/t1ft`, `${MACHINE}/t201`, `${MACHINE}/t202`]);
  });

  test("lists nothing for a space whose terminals all have panes", () => {
    const data = space1();
    data.terminals = data.terminals.filter((t) => !t.parent);

    expect(helpersOf(SPACE, data)).toEqual([]);
  });

  test("handles local addresses without a machine prefix", () => {
    const data = {
      spaces: [space(LOCAL_SPACE, LOCAL_TAB)],
      panes: [pane(LOCAL_TAB, "t7d")],
      terminals: [term("t7d"), term("t10m", { parent: "t7d" })],
    };

    expect(helpersOf(LOCAL_SPACE, data)).toEqual(["t10m"]);
  });
});
