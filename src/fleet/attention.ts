import { failureCounts } from "../shared/chat-status.js";
import { needsYou, isLoopingSession, type AttentionItem, type AttentionKind, type FleetSession } from "./types.js";

/**
 * Base weights. The ordering is the whole product decision: something the
 * agent cannot proceed without beats something that merely happened.
 */
const KIND_SCORE: Record<AttentionKind, number> = {
  blocked_approval: 1000,
  blocked_question: 900,
  // A finish that ends on a question: an answer is wanted, but nothing is held open.
  asked_question: 850,
  stalled: 700,
  looping: 690,
  errored: 600,
  finished_unreviewed: 300,
  context_pressure: 250,
};

/**
 * Past this share of the context window a session is close to compacting,
 * which costs it fidelity on everything it has already worked out. Worth
 * knowing before it happens rather than after.
 */
export const DEFAULT_CONTEXT_PRESSURE_PERCENT = 80;

/** States where a session is live enough that compacting would actually cost you. */
const CONTEXT_PRESSURE_STATES = new Set(["working", "finished", "awaiting_approval", "awaiting_input"]);

/**
 * Kinds that earn an unsolicited Telegram or Cliq message rather than a radar row: what waits on a person, an
 * approval or a question (a finish that ends on a question included). Plans have no fleet kind; they push through
 * the native path. Stalls, loops and quiet finishes stay on the radar and in the apps (spec 01).
 */
export const PUSH_KINDS: ReadonlySet<AttentionKind> = new Set<AttentionKind>([
  "blocked_approval",
  "blocked_question",
  "asked_question",
]);

/**
 * A finish pushes only while it is news. Sessions now stay on screen for a day,
 * but the push window stays what it always was, so a daemon that starts (or a
 * store that is new) does not announce every finish of the last 24 hours.
 * Blocked and stalled sessions are not bound by this: they are still waiting.
 */
export const PUSH_FINISH_WITHIN_MS = 15 * 60 * 1000;

/**
 * How long a turn may wait before it "seems stuck". Measured over 1,580 turns
 * on a real machine: after a tool result the model answered within 5 minutes
 * in 17 of 48 long waits and thinking alone ran up to 10, while 26 waits went
 * past 10 minutes — sessions that never came back. Nobody sits in API retries
 * for 5 minutes on a healthy day. A long-running tool never counts: builds,
 * renders and test suites legitimately run for many minutes.
 *
 * For external/fleet sources only (no event clock). Native chats use `stallOf` (3 min, 10 with a tool open) in
 * `src/shared/chat-status.ts`.
 */
export const STALLED_AFTER_MS = { model: 10 * 60_000, api: 5 * 60_000 } as const;

/**
 * Working, by Squeak's or Conductor's word, but waiting on the model (or an
 * API retry) for longer than `STALLED_AFTER_MS` allows. A hook heard since the
 * transcript's last entry is a sign of life, so it does not count as quiet.
 */
export function isStalled(session: FleetSession, nowMs: number): boolean {
  const waitingOn = session.waitingOn;
  // Squeak's own chats stall by the event clock (`stallOf`, decided in the session host), not by this timer.
  if (session.origin === "squeak") return false;
  if (session.retired || (waitingOn !== "model" && waitingOn !== "api") || !session.waitingSince) {
    return false;
  }
  if (session.state !== "working" && session.hostState !== "working") {
    return false;
  }
  if (session.stateSource === "hook" && session.lastActivityAt > session.waitingSince) {
    return false;
  }
  const quietMs = nowMs - Date.parse(session.waitingSince);
  return Number.isFinite(quietMs) && quietMs >= STALLED_AFTER_MS[waitingOn];
}

/** Working, and repeating the same failing step (looping.ts reads it off the transcript tail). */
export function isLooping(session: FleetSession): boolean {
  return isLoopingSession(session);
}

/**
 * Needs you by the one rule, with the clock: blocked, asks, looping, stalled, or an unseen failure inside the
 * 24 h window. What the radar and the duck count by.
 */
export function needsYouAt(session: FleetSession, nowMs: number): boolean {
  return needsYou({ ...session, stalled: isStalled(session, nowMs), updatedAt: session.lastActivityAt }, nowMs);
}

/** Waiting longer raises priority, but never enough to outrank a worse kind. */
const MAX_AGE_BONUS = 240;

/** Being able to act on a session from Telegram breaks ties in its favour. */
const ACTIONABLE_BONUS = 50;

/**
 * A session can want attention for more than one reason at once — it can have
 * just finished *and* be nearly out of context — so this returns every reason
 * rather than the first.
 */
export function classifyAttentions(
  session: FleetSession,
  contextPressurePercent = DEFAULT_CONTEXT_PRESSURE_PERCENT,
  nowMs: number | null = null,
): AttentionKind[] {
  const kinds: AttentionKind[] = [];

  if (nowMs !== null && isStalled(session, nowMs)) {
    kinds.push("stalled");
  }
  if (isLooping(session)) {
    kinds.push("looping");
  }

  switch (session.state) {
    case "awaiting_approval":
      kinds.push("blocked_approval");
      break;
    case "awaiting_input":
      kinds.push("blocked_question");
      break;
    case "error":
      // A failure the person has opened or dismissed is not asking for anything any more.
      // An old one stops counting after the 24 h window (chat-status `failureCounts`, by last activity).
      if (
        failureCounts(
          { errorSeenAt: session.errorSeenAt, updatedAt: session.lastActivityAt },
          nowMs ?? Number.NEGATIVE_INFINITY,
        )
      ) {
        kinds.push("errored");
      }
      break;
    case "finished":
      // Work the user already signed off on should stop asking to be reviewed.
      // A turn that ends on a question is waiting on the person, so it is that and not a quiet finish.
      // Helpers that keep a chat working (ducklings.ts) make it working, not finished, so this runs once, after the
      // last worker and the follow-up turn. A question is still the person's to answer.
      if (!session.retired) {
        if (session.asks) kinds.push("asked_question");
        else kinds.push("finished_unreviewed");
      }
      break;
    default:
      break;
  }

  if (
    !session.retired &&
    session.contextPercent !== null &&
    session.contextPercent >= contextPressurePercent &&
    CONTEXT_PRESSURE_STATES.has(session.state)
  ) {
    kinds.push("context_pressure");
  }

  return kinds;
}

/**
 * Whether this reason is worth an unsolicited message, for this session.
 *
 * A finish only interrupts when it is a Conductor chat. Every agent on the Mac
 * ends turns all day — a scratch session in a terminal finishing is not news,
 * and it was the bulk of what arrived. A Conductor session finishing is work
 * the user handed off and is waiting on, and it is the only kind they can open
 * and review from the phone. Blocked sessions still always push: being stuck
 * is urgent wherever it happens.
 */
export function shouldPush(kind: AttentionKind, session: FleetSession): boolean {
  if (!PUSH_KINDS.has(kind) || (session.origin === "sdk" && !session.hostId)) {
    return false;
  }
  if (kind === "asked_question") {
    return isActionable(session) || isReplyableTerminal(session);
  }
  return kind === "finished_unreviewed" ? isActionable(session) : true;
}

/**
 * A live terminal agent Squeak could type an answer into (the static part of `TerminalReplier.canReply`).
 * A question it asks is worth a push because the answer can go back; one it cannot answer stays on the radar.
 */
function isReplyableTerminal(session: FleetSession): boolean {
  return (
    session.origin === "terminal" &&
    !session.hostSessionId &&
    session.alive &&
    session.agentSessionId !== null &&
    session.transcriptPath !== null
  );
}

/** A session we can actually reply to, versus one we can only watch. */
export function isActionable(session: FleetSession): boolean {
  return session.rules?.actionable === true || session.origin === "squeak";
}

export function scoreAttention(params: {
  kind: AttentionKind;
  since: string;
  session: FleetSession;
  now: number;
}): number {
  const ageMinutes = Math.max(0, Math.floor((params.now - Date.parse(params.since)) / 60_000));
  const ageBonus = Number.isFinite(ageMinutes) ? Math.min(ageMinutes, MAX_AGE_BONUS) : 0;
  return KIND_SCORE[params.kind] + ageBonus + (isActionable(params.session) ? ACTIONABLE_BONUS : 0);
}

export function sortAttention(items: AttentionItem[]): AttentionItem[] {
  return [...items].sort((left, right) => {
    if (right.score !== left.score) {
      return right.score - left.score;
    }
    return left.session.key.localeCompare(right.session.key);
  });
}
