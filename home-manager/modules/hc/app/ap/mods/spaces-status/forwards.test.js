// Unit suite for port forwards: port-list parsing and validation, the forward terminal's hc command,
// and the start/stop decisions that keep forward terminals in line with the saved lists.
// The same file lives in `port-forward`: a mod cannot import from another mod's folder.

import { describe, expect, test } from "bun:test";
import { FORWARD_LABEL, SPEC_LABEL, parseSpec, validateSpec, forwardName, forwardCommand, planForwards, forwardTip } from "./forwards.js";

const SPACE = "deskapp/spc43ebd004878546ced32920248c23418";
const OTHER = "deskapp/sp6cb0083b5b454ecea6cdc4fb5403c623";
const EXAPP = "exapp/spfb13e68f10be07d14c400aee3ee1bf06";

const NAMES = { [SPACE]: "api", [OTHER]: "web", [EXAPP]: "infra" };
const nameOf = (id) => NAMES[id] ?? id;

// One forward terminal as `terminals()` describes it.
const fwd = (address, space, spec, state = "live") => ({ address, state, labels: { [FORWARD_LABEL]: space, [SPEC_LABEL]: spec } });

// A sidebar where deskapp and exapp are both loaded, with one space each plus `OTHER` on deskapp.
const world = (over = {}) => ({
  saved: { [SPACE]: "8080" },
  spaces: [
    { id: SPACE, machine: "deskapp" },
    { id: OTHER, machine: "deskapp" },
    { id: EXAPP, machine: "exapp" },
    { id: "spclocal", machine: null },
  ],
  layouts: [
    { name: null, layout: "ready" },
    { name: "deskapp", layout: "ready" },
    { name: "exapp", layout: "ready" },
  ],
  machines: [
    { name: "deskapp", target: "deskapp.n3x.net", via: false, temporary: false },
    { name: "exapp", target: "exapp.n3x.net", via: false, temporary: false },
  ],
  terminals: [],
  ...over,
});

describe("parseSpec", () => {
  test("normalizes entries, ignoring spaces and empty entries", () => {
    expect(parseSpec(" 8080, 3000 : 4000,,")).toEqual({
      spec: "8080,3000:4000",
      forwards: [{ local: 8080, remote: 8080 }, { local: 3000, remote: 4000 }],
    });
  });

  test("writes a single port when local and remote match", () => {
    expect(parseSpec("5173:5173").spec).toBe("5173");
  });

  test("empty input means no forwards", () => {
    expect(parseSpec("  ")).toEqual({ spec: "", forwards: [] });
  });

  test("rejects malformed entries", () => {
    expect(parseSpec("8080,abc").error).toBe('"abc" is not a port or local:remote pair');
    expect(parseSpec("1:2:3").error).toBe('"1:2:3" is not a port or local:remote pair');
  });

  test("rejects ports out of range", () => {
    expect(parseSpec("0").error).toBe("port 0 is out of range (1-65535)");
    expect(parseSpec("3000:70000").error).toBe("port 70000 is out of range (1-65535)");
  });

  test("rejects a local port listed twice", () => {
    expect(parseSpec("8080,8080:9090").error).toBe("local port 8080 is listed twice");
  });
});

describe("validateSpec", () => {
  test("rejects a local port forwarded by another space", () => {
    const saved = { [OTHER]: "3000,8080:80" };
    expect(validateSpec("9000,8080", SPACE, saved, nameOf).error).toBe("local port 8080 is already forwarded by web");
  });

  test("ignores the space's own saved list", () => {
    const saved = { [SPACE]: "8080" };
    expect(validateSpec("8080,9000", SPACE, saved, nameOf)).toEqual({
      spec: "8080,9000",
      forwards: [{ local: 8080, remote: 8080 }, { local: 9000, remote: 9000 }],
    });
  });

  test("passes parse errors through", () => {
    expect(validateSpec("x", SPACE, undefined, nameOf).error).toBe('"x" is not a port or local:remote pair');
  });
});

describe("forwardName", () => {
  test("is stable and fits hc's naming rule", () => {
    const name = forwardName(SPACE);
    expect(name).toBe(forwardName(SPACE));
    expect(name).toMatch(/^fwd-[0-9a-f]{8}$/);
    expect(forwardName(OTHER)).not.toBe(name);
  });
});

describe("forwardCommand", () => {
  test("runs keepup ssh in a hidden labelled terminal, through 1Password's agent", () => {
    expect(forwardCommand("/Users/ap", { space: SPACE, spec: "8080,3000:4000", target: "deskapp.n3x.net" })).toEqual([
      "run", "--bg", "--json", "--no-parent", "--rm",
      "--name", forwardName(SPACE),
      "--label", `${FORWARD_LABEL}=${SPACE}`,
      "--label", `${SPEC_LABEL}=8080,3000:4000`,
      "--",
      "/Users/ap/.local/utils/keepup", "ssh", "-N",
      "-o", "ExitOnForwardFailure=yes",
      "-o", "ServerAliveInterval=5",
      "-o", "ServerAliveCountMax=3",
      "-o", "BatchMode=yes",
      "-o", "IdentityAgent=~/.ssh/ssh_auth_sock",
      "-o", "IdentitiesOnly=yes",
      "-L", "127.0.0.1:8080:localhost:8080",
      "-L", "127.0.0.1:3000:localhost:4000",
      "deskapp.n3x.net",
    ]);
  });
});

describe("planForwards", () => {
  const empty = { start: [], kill: [], forget: [] };

  test("does nothing before any list was ever saved", () => {
    expect(planForwards(world({ saved: undefined, terminals: [fwd("t1", SPACE, "8080")] }))).toEqual(empty);
  });

  test("starts a saved space without a forward, on its machine's ssh target", () => {
    expect(planForwards(world())).toEqual({ ...empty, start: [{ space: SPACE, spec: "8080", target: "deskapp.n3x.net" }] });
  });

  test("keeps a live forward whose spec matches", () => {
    expect(planForwards(world({ terminals: [fwd("t1", SPACE, "8080")] }))).toEqual(empty);
  });

  test("kills a forward whose spec changed, and starts it again once it ended", () => {
    const changed = world({ saved: { [SPACE]: "8080,9000" }, terminals: [fwd("t1", SPACE, "8080")] });
    expect(planForwards(changed)).toEqual({ ...empty, kill: ["t1"] });

    const ended = world({ saved: { [SPACE]: "8080,9000" }, terminals: [fwd("t1", SPACE, "8080", "finished")] });
    expect(planForwards(ended)).toEqual({ ...empty, start: [{ space: SPACE, spec: "8080,9000", target: "deskapp.n3x.net" }] });
  });

  test("kills a forward whose list was cleared", () => {
    expect(planForwards(world({ saved: {}, terminals: [fwd("t1", SPACE, "8080")] }))).toEqual({ ...empty, kill: ["t1"] });
  });

  test("kills duplicate forwards of one space, keeping the first", () => {
    const dup = world({ terminals: [fwd("t1", SPACE, "8080"), fwd("t2", SPACE, "8080")] });
    expect(planForwards(dup)).toEqual({ ...empty, kill: ["t2"] });
  });

  test("forgets and stops a space that is gone from a loaded machine", () => {
    const gone = world({ spaces: [{ id: OTHER, machine: "deskapp" }], terminals: [fwd("t1", SPACE, "8080")] });
    expect(planForwards(gone)).toEqual({ ...empty, kill: ["t1"], forget: [SPACE] });
  });

  test("leaves everything alone while the machine is loading or unavailable", () => {
    for (const layout of ["loading", "unavailable"]) {
      const away = world({
        spaces: [],
        layouts: [{ name: "deskapp", layout }],
        terminals: [fwd("t1", SPACE, "8080")],
      });
      expect(planForwards(away)).toEqual(empty);
    }
  });

  test("leaves a machine missing from machines() alone", () => {
    const unknown = world({ spaces: [], layouts: [], terminals: [fwd("t1", SPACE, "8080")] });
    expect(planForwards(unknown)).toEqual(empty);
  });

  test("starts nothing for machines without an ssh target", () => {
    for (const machine of [
      { name: "deskapp", target: "deskapp.n3x.net", via: true, temporary: false },
      { name: "deskapp", target: "deskapp.n3x.net", via: false, temporary: true },
      { name: "deskapp", target: "", via: false, temporary: false },
    ]) {
      expect(planForwards(world({ machines: [machine] }))).toEqual(empty);
    }
  });

  test("starts nothing until the machine list is known", () => {
    expect(planForwards(world({ machines: [] }))).toEqual(empty);
  });

  test("starts nothing for a local space", () => {
    expect(planForwards(world({ saved: { spclocal: "8080" } }))).toEqual(empty);
  });

  test("ignores terminals without the forward label", () => {
    const other = { address: "t9", state: "finished", labels: { "show-me.8080": "http://x" } };
    expect(planForwards(world({ terminals: [other, fwd("t1", SPACE, "8080")] }))).toEqual(empty);
  });
});

describe("forwardTip", () => {
  test("lists each forward with its state and the target", () => {
    expect(forwardTip("8080,3000:4000", new Set([8080]), "deskapp.n3x.net")).toBe(
      ["Forwards to deskapp.n3x.net", "8080 → 8080 up", "3000 → 4000 down"].join("\n"),
    );
  });
});
