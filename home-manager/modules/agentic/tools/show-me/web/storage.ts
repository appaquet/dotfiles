/**
 * The part of `Storage` the reader and comment modules use. Modules take it as a
 * parameter defaulting to `localStorage`, so tests can pass a small fake.
 */
export type StorageLike = Pick<Storage, "getItem" | "setItem">;
