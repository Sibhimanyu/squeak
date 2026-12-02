// The client idempotency key of a Room action (21.7a): an optional `key` in the body of the owner's Room post, a Task
// action and an Ask answer. A retry after an uncertain send (a Mac waking, a dropped connection) carries the same key
// and is a no-op. The key is the client's own random text, so it is bounded and plain: it becomes part of a post id.
import { HttpError } from "../shared/router.js";

export const ACTION_KEY_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

/** The body's `key`, or undefined when there is none. Anything else than 8 to 64 letters, digits, `_` or `-` is a 400. */
export function parseActionKey(raw: unknown): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string" || !ACTION_KEY_PATTERN.test(raw)) {
    throw new HttpError(400, "key must be 8 to 64 letters, digits, - or _");
  }
  return raw;
}
