/**
 * ChatStatus: the one rule for what a chat's status means, decided once so the Pond tile, the sidebar mark, the
 * Room, the Duck badge and the phone cannot count it differently. Pure and portable (no Node imports, nothing from
 * `src/fleet/` or `src/native/`: those import this, never the other way). `classify` is stateless; `transition`
 * is the only place that compares two classifications.
 *
 * A chat needs you when it is
 *
 * - waiting on an approval, a plan or an answer (`approval`, `plan`, `question`; a finish that ends on a question is
 *   a `question`),
 * - repeating the same failing step (`looping`),
 * - a turn the model or the network has left hanging (`stalled`, only where the caller measured it), or
 * - failed (`failed`) and the person has not yet seen it.
 *
 * A failure stops counting when the person opens the chat or dismisses it (`errorSeenAt`), when the chat is sent
 * anything (the status leaves `error`), and after `RECENT_MS`, so an old failure nobody touched does not hold a red
 * mark for ever. The failure's own row stays in the chat either way.
 */

/** A native status (`src/native/types.ts` `SessionStatus`), a legacy native name, or a fleet state. */
export type ChatStatusName = string;

export type ChatNeedsYouReason = "approval" | "question" | "plan" | "looping" | "stalled" | "failed" | "access";

/** How soon an ask wants an answer (`shared/pond-wire.ts` `AskUrgency`, the same two words). Only `now` notifies. */
export type ChatUrgency = "now" | "whenever";

export type ChatActivity = "working" | "needs_you" | "error" | "idle";

/** The one fixed "recent" window: how long an unseen failure keeps counting, and how long a chat stays recent. */
export const RECENT_MS = 24 * 60 * 60 * 1000;

/** A native chat is stalled after this long with no event of any kind (progress, output, tool result). */
export const STALL_MS = 180_000;
/** The same, while a tool call is open: builds, renders and test suites are legitimately silent for minutes. */
export const STALL_TOOL_MS = 600_000;

/**
 * The one stall rule for native chats (Ducks and Ducklings). `lastEventAt` is the clock of the latest event of any
 * kind (ms; a Duck's `activity().lastAt`, a Duckling's `lastSeenAt`). No clock yet reads as not stalled. The caller
 * only asks while a turn or a helper is running. External/fleet sources with no event clock keep
 * `STALLED_AFTER_MS` in `src/fleet/attention.ts`.
 */
export function stallOf(input: { lastEventAt: number | null | undefined; toolOpen: boolean; nowMs: number }): boolean {
  const at = input.lastEventAt;
  if (at === null || at === undefined || !Number.isFinite(at) || at <= 0) return false;
  return input.nowMs - at > (input.toolOpen ? STALL_TOOL_MS : STALL_MS);
}

export interface ChatStatusInput {
  /** Native status, legacy native name, or fleet state. Unknown strings read as idle. */
  status: ChatStatusName;
  /** The chat finished on a question put to the person. */
  asks?: unknown;
  /** The urgency of the ask the chat waits on, where it is known (13.7b). Absent reads as `now`. */
  askUrgency?: ChatUrgency | undefined;
  looping?: unknown;
  retired?: boolean | undefined;
  /** The host's own view of the turn (fleet sessions only). */
  hostState?: string | null | undefined;
  /** When the person opened or dismissed the failure; absent or null = not yet. */
  errorSeenAt?: string | null | undefined;
  /** When the chat last changed (ISO): the failure's age and the `recent` flag. */
  updatedAt?: string | null | undefined;
  /** The caller measured that the turn is hanging. */
  stalled?: boolean | undefined;
  /** Running background helpers (Ducklings). They never make the Duck itself "working": only its own turn does. */
  ducklingsRunning?: number | undefined;
  /** A running Duckling has been silent past the stall limit (the caller measured it). It does not stall the Duck. */
  stalledDuckling?: StalledDuckling | undefined;
}

/** A Duckling (background helper) that has made no progress past the stall limit; the stall belongs to it, not to its Duck. */
export interface StalledDuckling {
  taskId: string;
  title: string;
  /** ISO time of the Duckling's last sign of life. */
  since?: string;
}

export interface ChatStatusContext {
  nowMs: number;
}

export interface ChatClassification {
  /** A turn is in flight or the chat waits on a person (the native busy set), or a Duckling runs. */
  busy: boolean;
  activity: ChatActivity;
  /** The Duck's own turn is open (running, stopping or waiting on a person). False when only Ducklings run. */
  turnOpen: boolean;
  /** Running Ducklings, beside the Duck's own state (0 when none). */
  ducklingsRunning: number;
  stalledDuckling?: StalledDuckling;
  needsYou?: { reason: ChatNeedsYouReason; since?: string; urgency?: ChatUrgency };
  /** Last changed within `RECENT_MS` (true when there is no date to judge by). */
  recent: boolean;
}

const LEGACY: Record<string, string> = {
  needs_user_permission: "awaiting_approval",
  needs_plan_response: "awaiting_plan",
  needs_user_input: "awaiting_answer",
  cancelling: "stopping",
};

const BUSY: ReadonlySet<string> = new Set([
  "working",
  "stopping",
  "awaiting_approval",
  "awaiting_plan",
  "awaiting_answer",
]);

function canonical(status: string): string {
  return LEGACY[status] ?? status;
}

/** The native busy set: a turn runs, is stopping, or waits on a person. */
export function isBusyStatus(status: ChatStatusName): boolean {
  return BUSY.has(canonical(status));
}

const WAITING: ReadonlySet<string> = new Set(["awaiting_approval", "awaiting_plan", "awaiting_answer"]);

/** The chat waits on a person: an approval, a plan or an answer. Always also busy. */
export function isWaitingStatus(status: ChatStatusName): boolean {
  return WAITING.has(canonical(status));
}

/** An error the person has not seen, still young enough to count. */
export function failureCounts(
  session: {
    errorSeenAt?: string | null | undefined;
    updatedAt?: string | null | undefined;
    retired?: boolean | undefined;
  },
  nowMs: number,
): boolean {
  if (session.retired || session.errorSeenAt) return false;
  const at = session.updatedAt ? Date.parse(session.updatedAt) : Number.NaN;
  // No age to judge by: count it (never hide a failure for want of a date).
  return !Number.isFinite(at) || nowMs - at <= RECENT_MS;
}

function reasonOf(input: ChatStatusInput, status: string, nowMs: number): ChatNeedsYouReason | null {
  if (status === "awaiting_approval") return "approval";
  if (status === "awaiting_plan") return "plan";
  if (status === "awaiting_input" || status === "awaiting_answer") return "question";
  if (status === "finished" && input.asks) return "question";
  if (!input.retired && input.looping && (status === "working" || input.hostState === "working")) return "looping";
  // A stall belongs to what is silent: the Duck's own only while its own turn is open (a silent Duckling is `stalledDuckling`).
  if (input.stalled && (status === "working" || status === "stopping")) return "stalled";
  if (status === "error" && failureCounts(input, nowMs)) return "failed";
  return null;
}

export function classify(input: ChatStatusInput, ctx: ChatStatusContext): ChatClassification {
  const status = canonical(input.status);
  const reason = reasonOf(input, status, ctx.nowMs);
  const helpers = (input.ducklingsRunning ?? 0) > 0;
  const at = input.updatedAt ? Date.parse(input.updatedAt) : Number.NaN;
  const recent = !Number.isFinite(at) || ctx.nowMs - at <= RECENT_MS;
  const busy = isBusyStatus(status) || status === "awaiting_input" || helpers;
  // The Duck is working only while its own turn is; Ducklings alone leave it idle with `ducklingsRunning` > 0.
  const activity: ChatActivity = reason
    ? reason === "failed"
      ? "error"
      : "needs_you"
    : status === "working" || status === "stopping"
      ? "working"
      : "idle";
  const out: ChatClassification = {
    busy,
    activity,
    turnOpen: isBusyStatus(status) || status === "awaiting_input",
    ducklingsRunning: Math.max(0, input.ducklingsRunning ?? 0),
    recent,
  };
  if (input.stalledDuckling) out.stalledDuckling = input.stalledDuckling;
  if (reason) {
    out.needsYou = {
      reason,
      ...(input.updatedAt ? { since: input.updatedAt } : {}),
      ...(input.askUrgency ? { urgency: input.askUrgency } : {}),
    };
  }
  return out;
}

/**
 * An open Member access request, as the Owner's Needs you sees it (13.2c): not a chat, but classified the same way so it
 * counts (`rollup`), notices (`transition`) and sorts like a Duck's question. `since` is when it was asked (ISO).
 */
export function classifyAccessRequest(since?: string | undefined): ChatClassification {
  return {
    busy: false,
    activity: "needs_you",
    turnOpen: false,
    ducklingsRunning: 0,
    needsYou: since ? { reason: "access", since } : { reason: "access" },
    recent: true,
  };
}

/** What a row carries on the wire: the classification without `activity` (a row says `working`, a rollup says the word). */
export interface ChatStatusWire {
  working: boolean;
  busy: boolean;
  /** The Duck's own turn is open: the step label ("writing") shows only then. */
  turnOpen: boolean;
  /** Running Ducklings (omitted when none). With `turnOpen` false the Duck reads Ready with these running. */
  ducklingsRunning?: number;
  /** A silent Duckling: its own stall, never the Duck's (omitted when none). */
  stalledDuckling?: StalledDuckling;
  needsYou?: { reason: ChatNeedsYouReason; since?: string; urgency?: ChatUrgency };
  recent: boolean;
}

/** One chat's classification as the row field `chatStatus`; the same shape on `/state`, `/native/sessions` and Ducks. */
export function chatStatusWire(c: ChatClassification): ChatStatusWire {
  return {
    working: c.activity === "working",
    busy: c.busy,
    turnOpen: c.turnOpen,
    ...(c.ducklingsRunning > 0 ? { ducklingsRunning: c.ducklingsRunning } : {}),
    ...(c.stalledDuckling ? { stalledDuckling: c.stalledDuckling } : {}),
    ...(c.needsYou ? { needsYou: c.needsYou } : {}),
    recent: c.recent,
  };
}

export interface ChatRollup {
  activity: ChatActivity;
  working: number;
  needsYou: number;
}

/** Needs you wins, then working, then error, else idle; a failed-only set draws `error`. */
export function rollup(statuses: readonly ChatClassification[]): ChatRollup {
  let working = 0;
  let needs = 0;
  let waiting = 0;
  let failed = 0;
  for (const s of statuses) {
    if (s.needsYou) {
      needs += 1;
      if (s.needsYou.reason === "failed") failed += 1;
      else waiting += 1;
    } else if (s.activity === "working") working += 1;
  }
  const activity: ChatActivity = waiting > 0 ? "needs_you" : working > 0 ? "working" : failed > 0 ? "error" : "idle";
  return { activity, working, needsYou: needs };
}

/**
 * The one Needs-you order (13.7b): `now` before `whenever` (no urgency reads as `now`), then newest first by `since`
 * (ISO; an item with no date sorts last in its group), ties kept in input order. The daemon sends this order and no
 * surface sorts on its own. Returns a new array.
 */
export function needsYouOrder<T>(
  items: readonly T[],
  read: (item: T) => { urgency?: ChatUrgency | undefined; since?: string | undefined },
): T[] {
  const keyed = items.map((item, i) => {
    const { urgency, since } = read(item);
    const at = since ? Date.parse(since) : Number.NaN;
    return { item, i, rank: urgency === "whenever" ? 1 : 0, at: Number.isFinite(at) ? at : -Infinity };
  });
  keyed.sort((a, b) => a.rank - b.rank || (a.at === b.at ? 0 : b.at - a.at) || a.i - b.i);
  return keyed.map((k) => k.item);
}

export interface ChatNotice {
  /** The reason the chat now needs you; callers own any wording. */
  kind: ChatNeedsYouReason;
  since?: string;
}

/**
 * Which notice kinds a surface wants. Structurally the daemon's per-channel notify settings (`ChannelNotify`), so a
 * channel's settings pass as they are; every field is optional and a missing one means on. Only approvals and
 * questions (a plan or an access request is a question) have a switch; looping, stalled and failed have none.
 */
export interface NoticeSettings {
  muted?: boolean;
  approval?: boolean;
  question?: boolean;
}

function noticeWanted(kind: ChatNeedsYouReason, settings: NoticeSettings | undefined): boolean {
  if (!settings) return true;
  if (settings.muted) return false;
  if (kind === "approval") return settings.approval !== false;
  if (kind === "question" || kind === "plan" || kind === "access") return settings.question !== false;
  return true;
}

/**
 * The notice when needs-you is entered or its reason changes; null for the same reason twice, for leaving it, or for
 * a kind the settings switch off (muted, or `approval` / `question` false). No settings: everything is wanted.
 */
export function transition(
  prev: ChatClassification | null | undefined,
  next: ChatClassification,
  settings?: NoticeSettings,
): ChatNotice | null {
  if (!next.needsYou) return null;
  // Only urgent asks notify (13.7b); a `whenever` ask waits in Needs you. One that turns urgent notices once.
  if (next.needsYou.urgency === "whenever") return null;
  const wasQuiet = prev?.needsYou?.urgency === "whenever";
  if (prev?.needsYou?.reason === next.needsYou.reason && !wasQuiet) return null;
  const { reason, since } = next.needsYou;
  if (!noticeWanted(reason, settings)) return null;
  return since ? { kind: reason, since } : { kind: reason };
}
