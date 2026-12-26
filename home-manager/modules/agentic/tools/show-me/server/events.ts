import { watch, type FSWatcher } from "node:fs";

import { COMMENT_DIRECTORY, COMMENT_FILE_NAME } from "../shared/comments.ts";

/** One root watcher serves all connected readers. Only invalidations cross the wire:
 * the existing routes remain responsible for deciding what a reader can see. */
export function reviewEvents(root: string, denied: (segment: string) => boolean) {
  const readers = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const encoder = new TextEncoder();
  let watcher: FSWatcher | undefined;
  let pulse: ReturnType<typeof setInterval> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending = "";

  function connect() {
    let reader: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        reader = controller;
        readers.add(reader);
        if (readers.size === 1) start();
        reader.enqueue(encoder.encode("data: sync\n\n"));
      },
      cancel() {
        readers.delete(reader);
        if (!readers.size) stop();
      },
    });
    return new Response(body, { headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    } });
  }

  function start() {
    try {
      watcher = watch(root, { recursive: true }, (_, name) => {
        if (!name) schedule("sync");
        else if (name === COMMENT_DIRECTORY || name === `${COMMENT_DIRECTORY}/${COMMENT_FILE_NAME}`) schedule("comments");
        else if (!name.split("/").some(denied)) schedule("files");
      });
      watcher.on("error", fallback);
      pulse = setInterval(() => broadcast(": keepalive\n\n"), 15000);
    } catch {
      fallback();
    }
  }

  function fallback() {
    watcher?.close();
    watcher = undefined;
    clearInterval(pulse);
    if (readers.size) pulse = setInterval(() => schedule("sync"), 1000);
  }

  function schedule(kind: string) {
    pending = pending && pending !== kind ? "sync" : kind;
    // Bound the delay even when a writer never pauses.
    timer ??= setTimeout(() => {
      broadcast(`data: ${pending}\n\n`);
      pending = "";
      timer = undefined;
    }, 100);
  }

  function broadcast(message: string) {
    const bytes = encoder.encode(message);
    for (const reader of readers) reader.enqueue(bytes);
  }

  function stop() {
    watcher?.close();
    watcher = undefined;
    clearInterval(pulse);
    clearTimeout(timer);
    timer = undefined;
    pending = "";
    for (const reader of readers) reader.close();
    readers.clear();
  }

  return { connect, stop };
}
