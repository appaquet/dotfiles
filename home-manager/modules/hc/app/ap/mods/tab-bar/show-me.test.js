// Unit suite for a space's live terminals: terminals labelled with `herdr.space`, the space's tab
// pane terminals, and the hc helper children that carry a show-me server's label. Only the module
// under test and bun's runner are imported.
// The same file lives in `spaces-status`: a mod cannot import from another mod's folder.

import { describe, expect, test } from "bun:test";
import { spaceTerminals, spaceUrl, spaceTicket, spaceShowMe, showMeTip } from "./show-me.js";

const MACHINE = "deskapp";
const SPACE = `${MACHINE}/spc43ebd004878546ced32920248c23418`;
const OTHER = `${MACHINE}/sp6cb0083b5b454ecea6cdc4fb5403c623`;
const ENGINE_TAB = `${MACHINE}/tbf17f4921f10eef9e831e43003a81268e`;
const BACKGROUND_TAB = `${MACHINE}/tb5a5f0c954401b2f78724755c71bffae0`;
const LOCAL_SPACE = "spfb13e68f10be07d14c400aee3ee1bf06";

// One core terminal as `terminals()` describes it.
const term = (address, { parent = null, labels = null, state = "live" } = {}) => ({ address, parent, labels, state });
const pane = (tab, terminal) => ({ tab, terminal });
const space = (id, ...tabs) => ({ id, tabs: tabs.map((id) => ({ id })) });
const addresses = (terms) => terms.map((t) => t.address);

// engine-mem-mode: the tab terminal carries `herdr.space`, its helper child carries the label.
const engine = () => ({
  spaces: [space(SPACE, ENGINE_TAB)],
  panes: [pane(ENGINE_TAB, `${MACHINE}/t14z`)],
  terminals: [
    term(`${MACHINE}/t14z`, { labels: { "herdr.space": "spc43ebd004878546ced32920248c23418" } }),
    term(`${MACHINE}/t15d`, { parent: `${MACHINE}/t14z`, labels: { "show-me.18605": "http://deskapp.n3x.net:18605/" } }),
  ],
});

// show-me-herdr-background: a tab made in the window, so no `herdr.space` anywhere.
const background = () => ({
  spaces: [space(OTHER, BACKGROUND_TAB)],
  panes: [pane(BACKGROUND_TAB, `${MACHINE}/t158`)],
  terminals: [
    term(`${MACHINE}/t158`, { labels: { "herdr.seen": "1" } }),
    term(`${MACHINE}/t159`, { parent: `${MACHINE}/t158`, labels: { "show-me.12990": "http://deskapp.n3x.net:12990/" } }),
  ],
});

describe("spaceTerminals", () => {
  test("finds a labelled tab terminal and the helper child that labels itself", () => {
    const data = engine();

    expect(addresses(spaceTerminals(SPACE, data))).toEqual([`${MACHINE}/t14z`, `${MACHINE}/t15d`]);
    expect(spaceShowMe(spaceTerminals(SPACE, data))).toEqual([
      { address: `${MACHINE}/t15d`, key: "show-me.18605", port: 18605, url: "http://deskapp.n3x.net:18605/" },
    ]);
  });

  test("finds an unlabelled tab terminal and its helper child", () => {
    const data = background();
    const terms = spaceTerminals(OTHER, data);

    expect(addresses(terms)).toEqual([`${MACHINE}/t158`, `${MACHINE}/t159`]);
    expect(spaceShowMe(terms).map((e) => e.address)).toEqual([`${MACHINE}/t159`]);
  });

  test("leaves out another space's terminals and their children", () => {
    const data = engine();
    data.terminals.push(
      term(`${MACHINE}/t50`, { labels: { "herdr.space": "sp6cb0083b5b454ecea6cdc4fb5403c623" } }),
      term(`${MACHINE}/t51`, { parent: `${MACHINE}/t50`, labels: { "show-me.11111": "http://deskapp.n3x.net:11111/" } }),
    );

    expect(addresses(spaceTerminals(SPACE, data))).toEqual([`${MACHINE}/t14z`, `${MACHINE}/t15d`]);
    expect(spaceShowMe(spaceTerminals(SPACE, data)).map((e) => e.key)).toEqual(["show-me.18605"]);
  });

  test("leaves out a child that opted into another space", () => {
    const data = engine();
    data.terminals.push(term(`${MACHINE}/t15e`, {
      parent: `${MACHINE}/t14z`,
      labels: { "herdr.space": "sp6cb0083b5b454ecea6cdc4fb5403c623", "show-me.22222": "http://deskapp.n3x.net:22222/" },
    }));

    expect(addresses(spaceTerminals(SPACE, data))).toEqual([`${MACHINE}/t14z`, `${MACHINE}/t15d`]);
  });

  test("ignores finished terminals", () => {
    const data = engine();
    data.terminals[1] = term(`${MACHINE}/t15d`, {
      parent: `${MACHINE}/t14z`,
      labels: { "show-me.18605": "http://deskapp.n3x.net:18605/" },
      state: "finished",
    });

    expect(addresses(spaceTerminals(SPACE, data))).toEqual([`${MACHINE}/t14z`]);
    expect(spaceShowMe(spaceTerminals(SPACE, data))).toEqual([]);
  });

  test("follows a grandchild through a helper", () => {
    const data = engine();
    data.terminals.push(term(`${MACHINE}/t15e`, {
      parent: `${MACHINE}/t15d`,
      labels: { "show-me.18606": "http://deskapp.n3x.net:18606/" },
    }));

    expect(addresses(spaceTerminals(SPACE, data))).toEqual([`${MACHINE}/t14z`, `${MACHINE}/t15d`, `${MACHINE}/t15e`]);
  });

  test("reads a local label without a machine prefix", () => {
    const data = {
      spaces: [space(LOCAL_SPACE)],
      panes: [],
      terminals: [term("t5t", { labels: { "herdr.space": LOCAL_SPACE } })],
    };

    expect(addresses(spaceTerminals(LOCAL_SPACE, data))).toEqual(["t5t"]);
    expect(spaceTerminals(`${MACHINE}/${LOCAL_SPACE}`, data)).toEqual([]);
  });

  test("finds a terminal in a split tab's second pane", () => {
    const data = engine();
    data.panes.push(pane(ENGINE_TAB, `${MACHINE}/t30`));
    data.terminals.push(term(`${MACHINE}/t30`, { labels: { "show-me.33333": "http://deskapp.n3x.net:33333/" } }));

    expect(addresses(spaceTerminals(SPACE, data))).toEqual([`${MACHINE}/t14z`, `${MACHINE}/t30`, `${MACHINE}/t15d`]);
    expect(spaceShowMe(spaceTerminals(SPACE, data)).map((e) => e.port)).toEqual([33333, 18605]);
  });

  test("enrols every tab of the space", () => {
    const data = {
      spaces: [space(SPACE, ENGINE_TAB, BACKGROUND_TAB)],
      panes: [pane(ENGINE_TAB, `${MACHINE}/t14z`), pane(BACKGROUND_TAB, `${MACHINE}/t40`)],
      terminals: [
        term(`${MACHINE}/t14z`, { labels: { "herdr.space": "spc43ebd004878546ced32920248c23418" } }),
        term(`${MACHINE}/t40`, { labels: { "show-me.44444": "http://deskapp.n3x.net:44444/" } }),
      ],
    };

    expect(addresses(spaceTerminals(SPACE, data))).toEqual([`${MACHINE}/t14z`, `${MACHINE}/t40`]);
    expect(spaceShowMe(spaceTerminals(SPACE, data)).map((e) => e.address)).toEqual([`${MACHINE}/t40`]);
  });

  test("leaves out a pane terminal that opted into another space", () => {
    const data = engine();
    data.panes.push(pane(ENGINE_TAB, `${MACHINE}/t41`));
    data.terminals.push(term(`${MACHINE}/t41`, { labels: { "herdr.space": "sp6cb0083b5b454ecea6cdc4fb5403c623" } }));

    expect(addresses(spaceTerminals(SPACE, data))).toEqual([`${MACHINE}/t14z`, `${MACHINE}/t15d`]);
  });

  test("accepts a label that already carries the machine prefix", () => {
    const data = background();
    data.terminals[0] = term(`${MACHINE}/t158`, { labels: { "herdr.space": "deskapp/sp6cb0083b5b454ecea6cdc4fb5403c623" } });

    expect(addresses(spaceTerminals(OTHER, data))).toEqual([`${MACHINE}/t158`, `${MACHINE}/t159`]);
  });
});

describe("spaceUrl", () => {
  test("prefers a labelled terminal over an unlabelled pane terminal", () => {
    const data = {
      spaces: [space(SPACE, ENGINE_TAB)],
      panes: [pane(ENGINE_TAB, `${MACHINE}/t158`)],
      terminals: [
        term(`${MACHINE}/t158`, { labels: { "space.url": "http://pane.n3x.net/" } }),
        term(`${MACHINE}/t14z`, { labels: { "herdr.space": "spc43ebd004878546ced32920248c23418", "space.url": "http://labelled.n3x.net/" } }),
      ],
    };

    expect(spaceUrl(spaceTerminals(SPACE, data))).toBe("http://labelled.n3x.net/");
  });

  test("is null when no terminal carries the label", () => {
    expect(spaceUrl(spaceTerminals(OTHER, background()))).toBeNull();
  });
});

describe("spaceTicket", () => {
  test("takes the first labelled terminal of the space, including hc children", () => {
    const data = {
      spaces: [space(SPACE, ENGINE_TAB)],
      panes: [pane(ENGINE_TAB, `${MACHINE}/t158`)],
      terminals: [
        term(`${MACHINE}/t158`),
        term(`${MACHINE}/t15d`, { parent: `${MACHINE}/t158`, labels: { "space.ticket": "https://linear.app/acme/issue/ENG-2" } }),
        term(`${MACHINE}/t14z`, { labels: { "herdr.space": "spc43ebd004878546ced32920248c23418", "space.ticket": "https://linear.app/acme/issue/ENG-1" } }),
      ],
    };

    expect(spaceTicket(spaceTerminals(SPACE, data))).toBe("https://linear.app/acme/issue/ENG-1");
    expect(spaceTicket(spaceTerminals(SPACE, { ...data, terminals: data.terminals.slice(0, 2) }))).toBe("https://linear.app/acme/issue/ENG-2");
  });

  test("ignores another space's ticket and empty labels", () => {
    const data = {
      spaces: [space(SPACE, ENGINE_TAB), space(OTHER, BACKGROUND_TAB)],
      panes: [pane(ENGINE_TAB, `${MACHINE}/t14z`)],
      terminals: [
        term(`${MACHINE}/t14z`, { labels: { "space.ticket": "" } }),
        term(`${MACHINE}/t16a`, { labels: { "herdr.space": "sp6cb0083b5b454ecea6cdc4fb5403c623", "space.ticket": "https://jira.acme.com/browse/OPS-9" } }),
      ],
    };

    expect(spaceTicket(spaceTerminals(SPACE, data))).toBeNull();
    expect(spaceTicket(spaceTerminals(OTHER, data))).toBe("https://jira.acme.com/browse/OPS-9");
  });
});

describe("spaceShowMe", () => {
  test("reports the highest port first", () => {
    const data = engine();
    data.terminals[1].labels["show-me.24730"] = "http://deskapp.n3x.net:24730/";

    expect(spaceShowMe(spaceTerminals(SPACE, data)).map((e) => e.port)).toEqual([24730, 18605]);
  });
});

describe("showMeTip", () => {
  test("lists every URL and the clear hint", () => {
    const entries = [
      { url: "http://deskapp.n3x.net:24730/" },
      { url: "http://deskapp.n3x.net:18605/" },
    ];

    expect(showMeTip(entries)).toBe(
      "Show-me (2)\nhttp://deskapp.n3x.net:24730/\nhttp://deskapp.n3x.net:18605/\nRight-click to clear",
    );
    expect(showMeTip([entries[0]])).toBe("Show-me · http://deskapp.n3x.net:24730/\nRight-click to clear");
  });
});
