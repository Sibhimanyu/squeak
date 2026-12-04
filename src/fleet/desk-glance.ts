import { needsYouOrder } from "../shared/chat-status.js";
import type {
  DeskGlanceWire,
  DeskNeedsYouWire,
  DeskReplyWire,
  DeskRoomWire,
  DeskWorkingPondWire,
} from "../shared/shapes.js";
import { deriveDuckState, deskMoodOf } from "./duck-mood.js";
import { classifySession } from "./notice-log.js";
import type { AttentionItem, FleetSession } from "./types.js";

/**
 * `/state.deskGlance` (spec 27, slice 27.1): what the menu bar popout and the floating duck draw, decided here so both
 * anchors and every client show the same rows. Needs you first (the one order, `needsYouOrder`), Ducks working now
 * grouped by Pond, Rooms with something unread, and the one mood word. Reads the snapshot and two cached answers; no
 * I/O.
 */

/** Rows per list: the popout is a glance, not an inbox. */
export const DESK_LIST_LIMIT = 20;

/** A reply stays on the glance this long after its turn ended; the Mac decides which one a Quick message gets. */
export const DESK_REPLY_WINDOW_MS = 60_000;
/** The bubble is a glance: a reply is clipped to this many characters. */
export const DESK_REPLY_CHARS = 140;
/** The observers' stand-in when a finished turn had no text to show. */
const NO_REPLY_TEXT = "Turn finished";

/** A Pond's unread and @mention counts, as the host's `/native/room/unread` reports them. */
export type RoomUnreadByPond = Record<string, { unread: number; mentions: number }>;

export interface DeskGlanceInput {
  active: readonly FleetSession[];
  attention: readonly AttentionItem[];
  nowMs: number;
  pondIdOf: ((session: FleetSession) => string | null) | null | undefined;
  rooms: RoomUnreadByPond;
  /** False when the session host does not answer: the duck sleeps offline. */
  hostReachable: boolean;
}

export function deskGlanceOf(input: DeskGlanceInput): DeskGlanceWire {
  const { active, nowMs, pondIdOf } = input;
  const pondOf = (session: FleetSession): string | null => pondIdOf?.(session) ?? null;

  const waiting: DeskNeedsYouWire[] = [];
  const workingByPond = new Map<string | null, FleetSession[]>();
  for (const session of active) {
    const c = classifySession(session, nowMs);
    if (c.needsYou) {
      waiting.push({
        key: session.key,
        title: session.title ?? null,
        duckName: session.duckName ?? null,
        pondId: pondOf(session),
        reason: c.needsYou.reason,
        urgency: c.needsYou.urgency ?? "now",
        since: c.needsYou.since ?? null,
        ask: session.asks ?? null,
      });
    } else if (c.activity === "working") {
      const id = pondOf(session);
      workingByPond.set(id, [...(workingByPond.get(id) ?? []), session]);
    }
  }

  const newest = (list: readonly FleetSession[]): number =>
    Math.max(...list.map((s) => Date.parse(s.lastActivityAt) || 0));
  const working: DeskWorkingPondWire[] = [...workingByPond]
    .sort(([, a], [, b]) => newest(b) - newest(a))
    .slice(0, DESK_LIST_LIMIT)
    .map(([pondId, list]) => ({
      pondId,
      ducks: [...list]
        .sort((a, b) => (Date.parse(b.lastActivityAt) || 0) - (Date.parse(a.lastActivityAt) || 0))
        .slice(0, DESK_LIST_LIMIT)
        .map((s) => ({
          key: s.key,
          title: s.title ?? null,
          duckName: s.duckName ?? null,
          line: s.detail ?? null,
        })),
    }));

  const rooms: DeskRoomWire[] = Object.entries(input.rooms)
    .filter(([, r]) => r.unread > 0 || r.mentions > 0)
    .map(([pondId, r]) => ({ pondId, unread: r.unread, mentions: r.mentions }))
    .sort((a, b) => b.mentions - a.mentions || b.unread - a.unread || a.pondId.localeCompare(b.pondId))
    .slice(0, DESK_LIST_LIMIT);

  const replies: DeskReplyWire[] = [];
  for (const session of active) {
    const at = Date.parse(session.lastActivityAt);
    const text = session.detail?.replace(/\s+/g, " ").trim();
    if (session.state !== "finished" || session.asks || !text || text === NO_REPLY_TEXT) continue;
    if (!Number.isFinite(at) || nowMs - at > DESK_REPLY_WINDOW_MS || at > nowMs) continue;
    replies.push({
      key: session.key,
      title: session.title ?? null,
      duckName: session.duckName ?? null,
      text: text.length > DESK_REPLY_CHARS ? `${text.slice(0, DESK_REPLY_CHARS - 1).trimEnd()}…` : text,
      at: session.lastActivityAt,
    });
  }
  replies.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

  return {
    mood: deskMoodOf(deriveDuckState([...active], [...input.attention], nowMs), input.hostReachable),
    needsYou: needsYouOrder(waiting, (w) => ({ urgency: w.urgency, since: w.since ?? undefined })).slice(
      0,
      DESK_LIST_LIMIT,
    ),
    working,
    rooms,
    replies: replies.slice(0, 5),
  };
}
