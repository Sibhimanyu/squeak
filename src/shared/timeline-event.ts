// The chat timeline event shapes and the one reader that checks an event another Mac sent (Node-free, so the daemon, the
// web and a pond document all read it the same way). Must not import node:*, src/native or src/flotilla.

export interface TimelineAuthor {
  id: string;
  name: string;
  /** One letter for the avatar. */
  initial: string;
  /** 21.8: who this is. Absent on an item written before: a person. */
  kind?: "person" | "duck" | "room";
}

/** The link from a chat message to the Room post that sent it. */
export interface FromRoom {
  postId: string;
  /** 21.2 (flag `roomPostThreads`): the Task card whose thread this message belongs to. Absent: not in a thread. */
  threadId?: string;
}

/**
 * Where a turn came from (ADR 0016). Required on every send; WorkState's one policy decides what each origin may produce
 * (a thread turn produces only thread entries; no origin lets Squeak post on a Duck's behalf).
 */
export type TurnOrigin =
  | { kind: "task"; taskId: string }
  | { kind: "thread"; duckId: string; postId?: string; taskId?: string }
  | { kind: "mention"; postId: string }
  | { kind: "handoff"; fromSessionId: string; taskId?: string }
  | { kind: "outside"; by?: { id: string; name: string } }
  | { kind: "auto"; by: "agent" | "squeak" };

/** The old turn fields an origin implies, for the readers that have not moved to `origin` yet (ADR 0016). */
export function legacyFieldsOfOrigin(origin: TurnOrigin): { room?: true; fromRoom?: FromRoom; auto?: true } {
  switch (origin.kind) {
    case "task":
    case "handoff":
      return { room: true };
    case "mention":
      return { fromRoom: { postId: origin.postId } };
    case "thread":
      return origin.postId
        ? { fromRoom: { postId: origin.postId, ...(origin.taskId ? { threadId: origin.taskId } : {}) } }
        : {};
    case "auto":
      // Only the agent's own turn has no prompt. A Squeak-sent turn (a compaction, a pull-request action) is an ordinary
      // prompt turn on the wire, as it was before origins.
      return origin.by === "agent" ? { auto: true } : {};
    case "outside":
      return {};
  }
}

/** An origin as another Mac sent it, rebuilt field by field; null when its kind is unknown or a field is malformed. */
export function readTurnOrigin(v: unknown): TurnOrigin | null {
  const o = rec(v);
  if (!o) return null;
  const opt = (x: unknown): x is string => x === undefined || okStr(x, 200);
  switch (o.kind) {
    case "task":
      return okStr(o.taskId, 200) ? { kind: "task", taskId: o.taskId } : null;
    case "thread":
      if (!okStr(o.duckId, 200) || !opt(o.postId) || !opt(o.taskId)) return null;
      return {
        kind: "thread",
        duckId: o.duckId,
        ...(o.postId ? { postId: o.postId as string } : {}),
        ...(o.taskId ? { taskId: o.taskId as string } : {}),
      };
    case "mention":
      return okStr(o.postId, 200) ? { kind: "mention", postId: o.postId } : null;
    case "handoff":
      if (!okStr(o.fromSessionId, 200) || !opt(o.taskId)) return null;
      return {
        kind: "handoff",
        fromSessionId: o.fromSessionId,
        ...(o.taskId ? { taskId: o.taskId as string } : {}),
      };
    case "outside": {
      if (o.by === undefined) return { kind: "outside" };
      const by = rec(o.by);
      if (!by || !okStr(by.id, 200) || !okStr(by.name, 200)) return null;
      return { kind: "outside", by: { id: by.id, name: by.name } };
    }
    case "auto":
      return o.by === "agent" || o.by === "squeak" ? { kind: "auto", by: o.by } : null;
    default:
      return null;
  }
}

export type StepKind = "thinking" | "tool" | "note" | "waiting" | "retrying" | "steer" | "error" | "progress";
export type StepStatus = "running" | "done" | "failed";
export type TurnOutcome = "done" | "stopped" | "failed";

export type TimelineBody =
  | {
      type: "turn.started";
      turnId: string;
      promptMessageId: string;
      /** Only the composer that sent it knows this: it reconciles that composer's optimistic turn. */
      clientNonce?: string;
      text: string;
      /** Absent: the owner of this host (a surface says "you"). */
      author?: TimelineAuthor;
      /** The queued prompt this turn is made from, so it leaves the queue exactly once. */
      queuedId?: string;
      /** The agent began this turn by itself (a background helper reported in): there is no prompt. */
      auto?: true;
      /** Sent from the pond's room (an @duck send, a task): the only turns the room shows. A direct chat has none. */
      room?: true;
      /** The Room post that put this message here (an @mention): the chat links back to it. Absent: not from a post. */
      fromRoom?: FromRoom;
      /** Where the turn came from (ADR 0016). Absent only on a turn written before it existed. */
      origin?: TurnOrigin;
      at: string;
    }
  | {
      type: "prompt.queued";
      queuedId: string;
      text: string;
      author?: TimelineAuthor;
      clientNonce?: string;
      /** Kept until the queued prompt starts its turn. Absent on one written before it existed. */
      origin?: TurnOrigin;
      at: string;
    }
  | { type: "prompt.dequeued"; queuedId: string; at: string }
  | {
      type: "step.added" | "step.updated";
      turnId: string;
      stepId: string;
      kind: StepKind;
      label: string;
      detail?: Record<string, unknown>;
      status: StepStatus;
      /** The author of a steer. */
      author?: TimelineAuthor;
      at: string;
    }
  | { type: "reply.done"; turnId: string; messageId: string; blockKey?: string; text: string; at: string }
  | {
      type: "turn.ended";
      turnId: string;
      outcome: TurnOutcome;
      error?: string;
      /** The final text message of the turn: the reply, shown outside the steps. */
      replyMessageId?: string;
      at: string;
    };

export type TimelineEvent = TimelineBody & { seq: number };

const rec = (v: unknown): Record<string, unknown> | null =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

const TIMELINE_TYPES = new Set([
  "turn.started",
  "prompt.queued",
  "prompt.dequeued",
  "step.added",
  "step.updated",
  "reply.done",
  "turn.ended",
]);
const STEP_KINDS = new Set<string>(["thinking", "tool", "note", "waiting", "retrying", "steer", "error", "progress"]);
const MAX_FIELD = 20_000;

const okStr = (v: unknown, max = MAX_FIELD): v is string => typeof v === "string" && v.length <= max;

function readAuthor(v: unknown): TimelineAuthor | undefined | null {
  if (v === undefined) return undefined;
  const a = rec(v);
  if (!a || !okStr(a.id, 100) || !okStr(a.name, 200) || !okStr(a.initial, 8)) return null;
  const kind =
    a.kind === "person" || a.kind === "duck" || a.kind === "room" ? (a.kind as "person" | "duck" | "room") : null;
  return { id: a.id, name: a.name, initial: a.initial, ...(kind ? { kind } : {}) };
}

/**
 * A timeline event as another Mac sent it (through a pond): checked field by field and rebuilt, so nothing
 * unexpected is passed on to a reader. null when it is not a well-formed event.
 */
export function readTimelineEvent(v: unknown): TimelineEvent | null {
  const e = rec(v);
  if (!e || typeof e.seq !== "number" || !Number.isInteger(e.seq) || e.seq < 1) return null;
  if (typeof e.type !== "string" || !TIMELINE_TYPES.has(e.type) || !okStr(e.at, 64)) return null;
  const author = readAuthor(e.author);
  if (author === null) return null;
  const base = { seq: e.seq, at: e.at };
  const withAuthor = author ? { author } : {};
  const origin = e.origin === undefined ? null : readTurnOrigin(e.origin);
  const withOrigin = origin ? { origin } : {};
  switch (e.type) {
    case "turn.started":
      if (!okStr(e.turnId, 100) || !okStr(e.promptMessageId, 100) || !okStr(e.text)) return null;
      return {
        ...base,
        type: "turn.started",
        turnId: e.turnId,
        promptMessageId: e.promptMessageId,
        text: e.text,
        ...withAuthor,
        ...(okStr(e.queuedId, 100) ? { queuedId: e.queuedId } : {}),
        ...(e.auto === true ? { auto: true as const } : {}),
        ...(rec(e.fromRoom) && okStr(rec(e.fromRoom)!.postId, 100)
          ? {
              fromRoom: {
                postId: rec(e.fromRoom)!.postId as string,
                ...(okStr(rec(e.fromRoom)!.threadId, 100) ? { threadId: rec(e.fromRoom)!.threadId as string } : {}),
              },
            }
          : {}),
        ...withOrigin,
      };
    case "prompt.queued":
      if (!okStr(e.queuedId, 100) || !okStr(e.text)) return null;
      return { ...base, type: "prompt.queued", queuedId: e.queuedId, text: e.text, ...withAuthor, ...withOrigin };
    case "prompt.dequeued":
      return okStr(e.queuedId, 100) ? { ...base, type: "prompt.dequeued", queuedId: e.queuedId } : null;
    case "step.added":
    case "step.updated": {
      if (!okStr(e.turnId, 100) || !okStr(e.stepId, 200) || !okStr(e.label, 2000)) return null;
      if (typeof e.kind !== "string" || !STEP_KINDS.has(e.kind)) return null;
      if (e.status !== "running" && e.status !== "done" && e.status !== "failed") return null;
      const detail = rec(e.detail);
      return {
        ...base,
        type: e.type,
        turnId: e.turnId,
        stepId: e.stepId,
        kind: e.kind as StepKind,
        label: e.label,
        status: e.status,
        ...(detail && JSON.stringify(detail).length <= MAX_FIELD ? { detail } : {}),
        ...withAuthor,
      };
    }
    case "reply.done":
      if (!okStr(e.turnId, 100) || !okStr(e.messageId, 100) || !okStr(e.text)) return null;
      return {
        ...base,
        type: "reply.done",
        turnId: e.turnId,
        messageId: e.messageId,
        text: e.text,
        ...(okStr(e.blockKey, 200) ? { blockKey: e.blockKey } : {}),
      };
    case "turn.ended":
      if (!okStr(e.turnId, 100)) return null;
      if (e.outcome !== "done" && e.outcome !== "stopped" && e.outcome !== "failed") return null;
      return {
        ...base,
        type: "turn.ended",
        turnId: e.turnId,
        outcome: e.outcome,
        ...(okStr(e.error, 2000) ? { error: e.error } : {}),
        ...(okStr(e.replyMessageId, 100) ? { replyMessageId: e.replyMessageId } : {}),
      };
    default:
      return null;
  }
}
