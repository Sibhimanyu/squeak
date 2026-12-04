// A Duck's Open/Closed presence (ADR 0007): the one flag per Duck, and the only writer of it. Open means its tab is
// open, Closed means its tab is closed; the flag changes when a person opens or closes a tab, or when a Closed Duck is
// given work. Everything else (Room, routes, tasks) asks this module; nothing else writes `state` to the store.
import { isWaitingStatus } from "../shared/chat-status.js";
import { logger } from "../utils/logger.js";
import type { DuckRow, NativeStore } from "./store.js";
import type { SessionRow } from "./types.js";

/** Why the flag changed: a person's tab action, or a Closed Duck being given work. */
export type PresenceWhy = "person" | "mention" | "request" | "duckling" | "task" | "message";

export interface DuckPresenceDeps {
  store: Pick<NativeStore, "duckRow" | "duckBySession" | "getSession" | "updateDuck">;
  /** The duck a chat belongs to, made when it has none. */
  duckOfSession(s: SessionRow): DuckRow | null;
  /** Called once per real change, after the write. */
  onChange(duckId: string): void;
  /** Builds the error the callers map to a 400 (Room's `RoomError`). */
  fail(message: string): Error;
}

export class DuckPresence {
  constructor(private readonly deps: DuckPresenceDeps) {}

  isOpen(duckId: string): boolean {
    return this.deps.store.duckRow(duckId)?.state === "open";
  }

  /** The one writer: puts a Duck open or closed and tells listeners only on a change. Returns `open`. */
  set(duckId: string, open: boolean, why: PresenceWhy): boolean {
    const duck = this.deps.store.duckRow(duckId);
    if (!duck) throw this.deps.fail("No such duck.");
    if ((duck.state === "open") !== open) {
      logger.debug("duck presence changed", { duckId, open, why });
      this.deps.store.updateDuck(duckId, { state: open ? "open" : "closed" });
      this.deps.onChange(duckId);
    }
    return open;
  }

  /** A person's tab action on a chat's Duck. Throws "No such chat." when the chat or its Duck is missing. */
  setForSession(sessionId: string, open: boolean): boolean {
    const s = this.deps.store.getSession(sessionId);
    if (!s) throw this.deps.fail("No such chat.");
    const duck = this.deps.duckOfSession(s);
    if (!duck) throw this.deps.fail("No such chat.");
    return this.set(duck.id, open, "person");
  }

  /**
   * Something gives a chat's Closed Duck work by itself (a Duckling's report, a question or approval waiting): it
   * opens again. An Open Duck, an archived chat or a chat with no Duck is left alone. Never throws.
   */
  wake(sessionId: string, why: PresenceWhy): boolean {
    try {
      const s = this.deps.store.getSession(sessionId);
      if (!s || s.archivedAt) return false;
      const duck = this.deps.duckOfSession(s);
      if (!duck || duck.state !== "closed") return false;
      this.set(duck.id, true, why);
      return true;
    } catch (error) {
      logger.warn("waking a closed duck failed", { error: String(error) });
      return false;
    }
  }

  /** The person messaging a Closed Duck reopens it. True when it was Closed (the route then restores its copy). */
  reopenForMessage(sessionId: string): boolean {
    // Looks the Duck up without making one: a message to a chat with no Duck yet leaves the store as it was.
    const duck = this.deps.store.duckBySession(sessionId);
    if (!duck || duck.state !== "closed") return false;
    this.set(duck.id, true, "message");
    return true;
  }

  /**
   * Closing a tab never answers for the Duck (ADR 0007): a Duck asking something keeps its question open. Only an
   * explicit stop stands it down (denying what it waits on). Returns the resulting `open` (false).
   */
  async closeTab(
    sessionId: string,
    options: { stop?: boolean | undefined },
    standDown: (options: { stop: boolean }) => Promise<void>,
  ): Promise<boolean> {
    const s = this.deps.store.getSession(sessionId);
    if (s && !(isWaitingStatus(s.status) && options.stop !== true)) await standDown({ stop: options.stop === true });
    return this.setForSession(sessionId, false);
  }

  /** Unarchive: a person opens the tab again. */
  openTab(sessionId: string): boolean {
    return this.setForSession(sessionId, true);
  }
}
