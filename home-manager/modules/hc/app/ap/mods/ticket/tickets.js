// A space's ticket: one URL (a GitHub or Linear issue, any tracker) saved per space in shared state
// and shown as an icon in the sidebar and tab bar. This module validates what the ticket dialog saves.
// It imports nothing, so it runs under bun.

/** Shared-state key of the saved tickets: `{ [spaceId]: url }`. */
export const TICKETS_KEY = "space.tickets";

/**
 * Checks the dialog's text: `{ url }` with the trimmed URL (`""` removes the ticket), or `{ error }`
 * with a message for the person. Only http and https URLs are links a browser opens.
 */
export function validateTicket(text) {
  const url = text.trim();
  if (!url) return { url: "" };

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { error: "Not a URL: start it with https://" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return { error: "Only http and https links are supported" };
  return { url };
}
