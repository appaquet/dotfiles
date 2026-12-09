// Unit suite for picking out the spaces `jjwh` asked the window to show.

import { describe, expect, test } from "bun:test";
import { spacesToShow } from "./show.js";

const REMOTE = "deskapp/spc43ebd004878546ced32920248c23418";
const LOCAL = "spclocal";

const term = (address, labels, state = "live") => ({ address, state, labels });
const spaces = [{ id: REMOTE }, { id: LOCAL }];

describe("spacesToShow", () => {
  test("a local ask names its local space", () => {
    const terminals = [term("t5", { "herdr.space": LOCAL, "ap.show": "1" })];
    expect(spacesToShow({ terminals, spaces })).toEqual([{ address: "t5", space: LOCAL }]);
  });

  test("a remote ask names the space with its machine", () => {
    const terminals = [term("deskapp/t9", { "herdr.space": "spc43ebd004878546ced32920248c23418", "ap.show": "1" })];
    expect(spacesToShow({ terminals, spaces })).toEqual([{ address: "deskapp/t9", space: REMOTE }]);
  });

  test("an ask waits until the window has adopted its space", () => {
    const terminals = [term("t6", { "herdr.space": "spnew", "ap.show": "1" })];
    expect(spacesToShow({ terminals, spaces })).toEqual([]);
    expect(spacesToShow({ terminals, spaces: [...spaces, { id: "spnew" }] })).toEqual([{ address: "t6", space: "spnew" }]);
  });

  test("terminals without an ask, without a space, or no longer live are ignored", () => {
    const terminals = [
      term("t1", { "herdr.space": LOCAL }),
      term("t2", null),
      term("t3", { "ap.show": "1" }),
      term("t4", { "herdr.space": LOCAL, "ap.show": "1" }, "exited"),
      term("t5", { "herdr.space": LOCAL, "ap.show": "" }),
    ];
    expect(spacesToShow({ terminals, spaces })).toEqual([]);
  });

  test("several asks keep the list order", () => {
    const terminals = [
      term("t5", { "herdr.space": LOCAL, "ap.show": "1" }),
      term("deskapp/t9", { "herdr.space": "spc43ebd004878546ced32920248c23418", "ap.show": "1" }),
    ];
    expect(spacesToShow({ terminals, spaces }).map((a) => a.space)).toEqual([LOCAL, REMOTE]);
  });
});
