import { classify, transition, type ChatClassification, type ChatNeedsYouReason } from "../shared/chat-status.js";
import { isLooping, isStalled } from "./attention.js";
import type { FleetSession } from "./types.js";

/**
 * One needs-you notice, decided by the daemon (01.5a): a chat entered a needs-you reason, or changed reason. Published
 * as `/state.notices`; nothing reads it until the Mac drops its own detection (01.8, same release).
 */
export interface Notice {
  /** `sessionKey|kind|since-or-time`: derived, so it is the same on every poll and across clients. */
  id: string;
  sessionKey: string;
  kind: NoticeKind;
  /** When the chat entered the state, as the row says (its `lastActivityAt`); absent when unknown. */
  since?: string;
  /** The daemon's clock when it saw the transition, ISO. */
  at: string;
}

/**
 * A needs-you reason, or `finished`: a turn ended cleanly. `finished` is for the Mac's banners only (Telegram and Cliq
 * push approvals, questions and plans, through `PUSH_KINDS`, and never see it).
 */
export type NoticeKind = ChatNeedsYouReason | "finished";

/** Newest first, at most this many. */
export const NOTICE_LIMIT = 50;
/**
 * And none older than this: the Mac polls every few seconds, so ten minutes covers a sleep or a reconnect while a
 * client that dedupes by id never replays a stale banner. The cap bounds a burst.
 */
export const NOTICE_TTL_MS = 10 * 60 * 1000;

/** A fleet row's classification: the one input list that `/state` rows and the notice log both use. */
export function classifySession(session: FleetSession, nowMs: number): ChatClassification {
  return classify(
    {
      status: session.state,
      asks: session.asks,
      looping: isLooping(session) ? session.looping : undefined,
      retired: session.retired,
      hostState: session.hostState,
      errorSeenAt: session.errorSeenAt,
      updatedAt: session.lastActivityAt,
      stalled: isStalled(session, nowMs),
      ducklingsRunning: session.ducklings?.running,
    },
    { nowMs },
  );
}

/**
 * The turn has ended and the chat is quiet: what the Mac's detector calls `.finished` (`NotificationPolicy.detect`,
 * `effective`). Running helpers keep a chat working (`busy`), a question or a failure is a needs-you reason, and only
 * Squeak's own chats and an add-on host app count, as in the Mac's notification policy.
 */
function hasEnded(session: FleetSession, c: ChatClassification): boolean {
  if (session.state !== "finished" || c.busy || c.needsYou) return false;
  return session.origin === "squeak" || session.origin === "conductor";
}

/**
 * Remembers each chat's last classification (in memory only) and turns changes into notices. The first `observe`
 * after start is the baseline: chats already waiting then get no notice, so a restart is silent. A chat that first
 * appears later counts as new. The Mac's banners have no daemon settings (Telegram's and Cliq's gate their own
 * pushes, not these), so every kind is on.
 */
export class NoticeLog {
  private readonly prev = new Map<string, ChatClassification>();
  private readonly ended = new Map<string, boolean>();
  private recent: Notice[] = [];
  private primed = false;
  private focused: () => string | null = () => null;
  private wanted: (kind: "needs-you" | "finished") => boolean = () => true;

  /** The fleet key of the chat the Mac has in front (01.5b); a notice for it is dropped, the user is looking at it. */
  setFocused(read: () => string | null): void {
    this.focused = read;
  }

  /**
   * 19.14: whether the person wants a kind of notice (null: every kind, today's behaviour). A dropped notice is still
   * tracked, so turning a choice back on never replays what happened while it was off.
   */
  setWanted(read: (kind: "needs-you" | "finished") => boolean): void {
    this.wanted = read;
  }

  observe(sessions: readonly FleetSession[], nowMs: number): void {
    const seen = new Set<string>();
    const fresh: Notice[] = [];
    const focusedKey = this.focused();
    for (const session of sessions) {
      seen.add(session.key);
      const next = classifySession(session, nowMs);
      const known = this.prev.has(session.key);
      const wasEnded = this.ended.get(session.key) ?? false;
      const isEnded = hasEnded(session, next);
      const needs = this.primed ? transition(this.prev.get(session.key), next) : null;
      // The Mac announces only a chat it saw before (a new chat has no observed transition).
      const finished = this.primed && known && isEnded && !wasEnded;
      const notice: { kind: NoticeKind; since?: string | undefined } | null =
        needs ?? (finished ? { kind: "finished", since: session.lastActivityAt } : null);
      this.prev.set(session.key, next);
      this.ended.set(session.key, isEnded);
      if (!notice || session.key === focusedKey) continue;
      if (!this.wanted(notice.kind === "finished" ? "finished" : "needs-you")) continue;
      fresh.push({
        id: `${session.key}|${notice.kind}|${notice.since ?? nowMs}`,
        sessionKey: session.key,
        kind: notice.kind,
        ...(notice.since ? { since: notice.since } : {}),
        at: new Date(nowMs).toISOString(),
      });
    }
    for (const key of [...this.prev.keys()]) {
      if (seen.has(key)) continue;
      this.prev.delete(key);
      this.ended.delete(key);
    }
    this.primed = true;
    this.recent = [...fresh.reverse(), ...this.recent].slice(0, NOTICE_LIMIT);
  }

  /** Newest first; ages out on read too, so a quiet daemon stops listing old notices. */
  list(nowMs: number): Notice[] {
    return this.recent.filter((n) => nowMs - Date.parse(n.at) <= NOTICE_TTL_MS);
  }
}
