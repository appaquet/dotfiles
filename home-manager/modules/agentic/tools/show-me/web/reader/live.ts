type Update = "files" | "comments" | "sync";

/** Serialize refreshes, keeping one trailing update for changes received during a read. */
export function liveUpdates(refresh: (kind: Update) => Promise<void>) {
  let running = false;
  let pending: Update | undefined;

  return async (kind: Update) => {
    pending = pending && pending !== kind ? "sync" : kind;
    if (running) return;
    running = true;
    try {
      while (pending) {
        const current = pending;
        pending = undefined;
        await refresh(current);
      }
    } finally {
      running = false;
    }
  };
}
