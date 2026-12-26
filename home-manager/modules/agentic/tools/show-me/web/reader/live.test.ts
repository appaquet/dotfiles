import { expect, test } from "bun:test";

import { liveUpdates } from "./live.ts";

test("a burst during a slow read ends with one reconciliation covering both kinds of changes", async () => {
  const started: string[] = [];
  const first = Promise.withResolvers<void>();
  const update = liveUpdates(async (kind) => {
    started.push(kind);
    await first.promise;
  });
  const finished = update("files");
  void update("comments");
  void update("files");
  void update("files");
  expect(started).toEqual(["files"]);
  first.resolve();
  await finished;
  expect(started).toEqual(["files", "sync"]);
});
