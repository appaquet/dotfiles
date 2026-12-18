/**
 * Browser side of the comment API: lists, creates, edits, resolves, reopens and deletes
 * review comments through the show-me server, which keeps them in the review root.
 *
 * The feedback component takes a `CommentBackend`, so tests can pass a fake.
 */

import type { CommentIdentity, JudgedComment, NewReviewComment } from "../../shared/comments.ts";

/** Path of the comment API on the show-me server. */
export const COMMENTS_ENDPOINT = "/_show-me/api/comments";

/** Where comments are read from and saved to. Every call rejects with a message AP can act on. */
export type CommentBackend = {
  list(): Promise<JudgedComment[]>;
  create(comment: NewReviewComment): Promise<JudgedComment>;
  update(id: string, change: CommentChange): Promise<JudgedComment>;
  remove(id: string): Promise<void>;
  clear(targets: CommentIdentity[]): Promise<number>;
};

/** One change to a stored comment: new text, resolution with a note, or reopening. */
export type CommentChange = { body: string } | { status: "resolved"; note: string } | { status: "open" };

/** The part of `fetch` the backend uses, so tests can answer requests themselves. */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * A backend talking to the show-me server that served the page. Writes go to the
 * same origin, which the server requires.
 */
export function serverBackend(endpoint = COMMENTS_ENDPOINT, request: FetchLike = (input, init) => fetch(input, init)): CommentBackend {
  const send = async (url: string, init: RequestInit): Promise<unknown> => {
    let response: Response;
    try {
      response = await request(url, { cache: "no-store", ...init });
    } catch {
      throw new Error("The show-me server did not answer. Check that it is running.");
    }

    if (!response.ok) throw new Error(await failureMessage(response));
    return await response.json();
  };
  const json = (method: string, body: unknown): RequestInit => ({
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const itemUrl = (id: string) => `${endpoint}/${encodeURIComponent(id)}`;

  return {
    async list() {
      const body = (await send(endpoint, {})) as { comments?: unknown };
      if (!Array.isArray(body?.comments)) throw new Error("The server sent an unreadable comment list.");
      return body.comments as JudgedComment[];
    },
    async create(comment) {
      return (await send(endpoint, json("POST", comment))) as JudgedComment;
    },
    async update(id, change) {
      return (await send(itemUrl(id), json("PATCH", change))) as JudgedComment;
    },
    async clear(targets) {
      const body = (await send(`${endpoint}/clear`, json("POST", { targets }))) as { deleted?: unknown } | null;
      const deleted = body?.deleted;
      if (typeof deleted !== "number" || !Number.isInteger(deleted) || deleted < 0 || deleted > targets.length) {
        throw new Error("The server sent an unreadable deletion result.");
      }
      return deleted;
    },
    async remove(id) {
      await send(itemUrl(id), { method: "DELETE" });
    },
  };
}

/** The server's own error text, which already says what to do, or the status when it has none. */
async function failureMessage(response: Response): Promise<string> {
  let text = "";
  try {
    text = (await response.text()).trim();
  } catch {
    // An unreadable body falls back to the status below.
  }
  return text || `The server answered ${response.status}.`;
}
