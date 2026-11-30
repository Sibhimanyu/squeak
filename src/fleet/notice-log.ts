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
  kind: ChatNeedsYouReason;
  /** When the chat entered the state, as the row says (its `lastActivityAt`); absent when unknown. */
  since?: string;
  /** The daemon's clock when it saw the transition, ISO. */
  at: string;
}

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
 * Remembers each chat's last classification (in memory only) and turns changes into notices. The first `observe`
 * after start is the baseline: chats already waiting then get no notice, so a restart is silent. A chat that first
 * appears later counts as new. The Mac's banners have no daemon settings (Telegram's and Cliq's gate their own
 * pushes, not these), so every kind is on.
 */
export class NoticeLog {
  private readonly prev = new Map<string, ChatClassification>();
  private recent: Notice[] = [];
  private primed = false;
  private focused: () => string | null = () => null;

  /** The fleet key of the chat the Mac has in front (01.5b); a notice for it is dropped, the user is looking at it. */
  setFocused(read: () => string | null): void {
    this.focused = read;
  }

  observe(sessions: readonly FleetSession[], nowMs: number): void {
    const seen = new Set<string>();
    const fresh: Notice[] = [];
    const focusedKey = this.focused();
    for (const session of sessions) {
      seen.add(session.key);
      const next = classifySession(session, nowMs);
      const notice = this.primed ? transition(this.prev.get(session.key), next) : null;
      this.prev.set(session.key, next);
      if (!notice || session.key === focusedKey) continue;
      fresh.push({
        id: `${session.key}|${notice.kind}|${notice.since ?? nowMs}`,
        sessionKey: session.key,
        kind: notice.kind,
        ...(notice.since ? { since: notice.since } : {}),
        at: new Date(nowMs).toISOString(),
      });
    }
    for (const key of [...this.prev.keys()]) if (!seen.has(key)) this.prev.delete(key);
    this.primed = true;
    this.recent = [...fresh.reverse(), ...this.recent].slice(0, NOTICE_LIMIT);
  }

  /** Newest first; ages out on read too, so a quiet daemon stops listing old notices. */
  list(nowMs: number): Notice[] {
    return this.recent.filter((n) => nowMs - Date.parse(n.at) <= NOTICE_TTL_MS);
  }
}
