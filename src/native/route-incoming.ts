// Owns the one pure rule for a message to a Duck: start, steer, queue, stop or drop, by who sent it and who started
// the turn. Must not touch the host, the store or the clock; callers (21.11) apply the outcome.
import type { MessageAuthor } from "./types.js";

export type IncomingRoute = "start" | "steer" | "queue" | "stop" | "drop";

/** A message to a Duck. `from` absent means the Owner (as on a stored message). */
export interface IncomingMessage {
  from?: MessageAuthor | undefined;
  /** A Stop request rather than text. */
  stop?: boolean;
  /** Nothing to deliver (blank text, no attachment). */
  empty?: boolean;
}

/** The Duck's open turn, or null when it is idle. `startedBy` absent means the Owner started it. */
export interface RunningTurn {
  startedBy?: MessageAuthor | undefined;
}

const sameSender = (a: MessageAuthor | undefined, b: MessageAuthor | undefined): boolean =>
  a === undefined || b === undefined ? a === b : a.id === b.id;

export function routeIncoming(message: IncomingMessage, turn: RunningTurn | null): IncomingRoute {
  if (message.empty) return "drop";
  if (message.stop) {
    if (!turn) return "drop";
    return message.from === undefined || sameSender(message.from, turn.startedBy) ? "stop" : "drop";
  }
  if (!turn) return "start";
  return sameSender(message.from, turn.startedBy) ? "steer" : "queue";
}
