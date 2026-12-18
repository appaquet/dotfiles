import { describe, expect, test } from "bun:test";

import type { JudgedComment } from "../../shared/comments.ts";
import { type FetchLike, serverBackend } from "./backend.ts";

type Call = { url: string; method: string; contentType: string | null; body: unknown };

const stored: JudgedComment = {
  id: "c_1a2b3c",
  source: { kind: "doc", path: "src/main.rs" },
  target: { kind: "lines", start: 4, end: 5 },
  quote: "fn count(text: &str) {",
  prefix: "",
  suffix: "",
  body: "Name this word_counts.",
  createdAt: "2026-12-11T10:00:00Z",
  status: "open",
  resolution: null,
  outdated: false,
};

/** A fake server answering every request with `reply` and recording what it received. */
function fakeServer(reply: () => Response | Promise<Response>) {
  const calls: Call[] = [];
  const request: FetchLike = async (url, init = {}) => {
    const headers = new Headers(init.headers);
    calls.push({
      url,
      method: init.method ?? "GET",
      contentType: headers.get("Content-Type"),
      body: typeof init.body === "string" ? JSON.parse(init.body) : null,
    });
    return await reply();
  };
  return { calls, backend: serverBackend("/_show-me/api/comments", request) };
}

describe("server backend", () => {
  test("lists the comments of the review", async () => {
    const { calls, backend } = fakeServer(() => Response.json({ v: 2, comments: [stored] }));

    expect(await backend.list()).toEqual([stored]);
    expect(calls).toEqual([{ url: "/_show-me/api/comments", method: "GET", contentType: null, body: null }]);
  });

  test("creates a comment with a JSON body and returns the stored record", async () => {
    const { calls, backend } = fakeServer(() => Response.json(stored, { status: 201 }));
    const { id: _id, createdAt: _createdAt, status: _status, resolution: _resolution, ...input } = stored;

    expect(await backend.create(input)).toEqual(stored);
    expect(calls).toEqual([{ url: "/_show-me/api/comments", method: "POST", contentType: "application/json", body: input }]);
  });

  test("edits, resolves and reopens through PATCH on the comment's URL", async () => {
    const { calls, backend } = fakeServer(() => Response.json(stored));

    await backend.update("c_1a2b3c", { body: "Rename it." });
    await backend.update("c_1a2b3c", { status: "resolved", note: "Renamed." });
    await backend.update("c_1a2b3c", { status: "open" });

    expect(calls).toEqual([
      { url: "/_show-me/api/comments/c_1a2b3c", method: "PATCH", contentType: "application/json", body: { body: "Rename it." } },
      { url: "/_show-me/api/comments/c_1a2b3c", method: "PATCH", contentType: "application/json", body: { status: "resolved", note: "Renamed." } },
      { url: "/_show-me/api/comments/c_1a2b3c", method: "PATCH", contentType: "application/json", body: { status: "open" } },
    ]);
  });

  test("deletes through DELETE without a body", async () => {
    const { calls, backend } = fakeServer(() => Response.json(stored));

    await backend.remove("c_1a2b3c");
    expect(calls).toEqual([{ url: "/_show-me/api/comments/c_1a2b3c", method: "DELETE", contentType: null, body: null }]);
  });

  test("clears a fixed list of comment identities with one JSON request", async () => {
    const { calls, backend } = fakeServer(() => Response.json({ deleted: 1 }));
    const targets = [{ id: stored.id, createdAt: stored.createdAt }];

    expect(await backend.clear(targets)).toBe(1);
    expect(calls).toEqual([{ url: "/_show-me/api/comments/clear", method: "POST", contentType: "application/json", body: { targets } }]);
  });

  test("rejects with the server's own message", async () => {
    const { backend } = fakeServer(() => new Response("No comment with id \"c_000000\". List comments to see the current ids.\n", { status: 404 }));

    await expect(backend.remove("c_000000")).rejects.toThrow('No comment with id "c_000000". List comments to see the current ids.');
  });

  test("rejects with the status when the server gives no message", async () => {
    const { backend } = fakeServer(() => new Response("", { status: 500 }));

    await expect(backend.list()).rejects.toThrow("The server answered 500.");
  });

  test("rejects with a hint when the server is unreachable", async () => {
    const { backend } = fakeServer(() => Promise.reject(new TypeError("Failed to fetch")));

    await expect(backend.update("c_1a2b3c", { body: "x" })).rejects.toThrow("The show-me server did not answer. Check that it is running.");
  });

  test("rejects a list answer without comments", async () => {
    const { backend } = fakeServer(() => Response.json({ v: 2 }));

    await expect(backend.list()).rejects.toThrow("The server sent an unreadable comment list.");
  });
});
