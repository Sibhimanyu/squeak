// WorkState's vocabulary (design section 3.1): the facts that go in, the views that come out, and the records the
// reducer folds them into. Pure types, no behaviour. Deviations from the design text are marked "deviation".

import type { StepKind, StepStatus, TurnOrigin, TurnOutcome } from "../../shared/timeline-event.js";
import type { RoomTask, TaskPlace } from "../room-task-types.js";
import type { HandedTo, TaskAction, TaskClaim, TaskEffect, TaskEvent } from "./moves.js";

export type { TaskAction };

export interface Duckling {
  id: string;
  name: string;
  status: "running" | "done" | "failed";
}

/** A thing a finished Task points at, drawn as a small chip on the card. */
export interface Chip {
  kind: "file" | "link" | "pr" | "note";
  label: string;
  ref?: string;
}

export interface PrFacts {
  number?: number;
  url?: string;
  title?: string;
  state: "open" | "merged" | "closed";
}

/** Who acted. `member`: a call made for a Pond Member (not this Mac's Owner); see `whoMay`. */
export interface Actor {
  id: string;
  name: string;
  member?: boolean;
}

/** What an `act` fact carries beyond the action's name (today's per-action inputs, one bag). */
export interface ActArgs {
  /** go / new / allow: the Duck that takes the Task. */
  to?: HandedTo;
  place?: TaskPlace;
  /** go / new: the Task is held in plan mode from its first turn. */
  plan?: { priorMode?: string };
  /** approve: it joins the start line. */
  line?: boolean;
  claim?: TaskClaim;
  /** answer: the request being answered. */
  requestId?: string;
  text?: string;
}

/** The spec of a Task, as the Room made it (the row RoomTask keeps). Deviation: `messageId` optional (outside Tasks have none). */
export interface TaskSpec {
  messageId?: string;
  text: string;
  title: string;
  proposed?: boolean;
  /** A Member's Task without the start permission waits for the Owner (`gate`). */
  approval?: RoomTask["approval"];
  parentTaskId?: string;
  discussion?: RoomTask["discussion"];
  createdAt?: number;
  /** Where the Task came from; a Room-made Task defaults to "task". */
  origin?: TurnOrigin["kind"];
}

/**
 * The fields of a Task a `spec` fact (or a `routed` fact's patch) may set: the Task's words and what the Room, the decider,
 * a person or the card's Duck wrote on it. Never a lifecycle field (state, handedTo, stopped, paused, failures, needsYou,
 * plan, claim, proposed, result, resumedAt, updatedAt): those change only through a `move` fact.
 */
export const SPEC_KEYS = [
  "text",
  "title",
  "discussion",
  "summary",
  "suggestion",
  "candidates",
  "routing",
  "place",
  "role",
  "planMode",
  "inLine",
  "approval",
  "milestones",
  "nextStep",
  "decisions",
  "asked",
  "refusals",
  "denied",
  "overlaps",
  "split",
  "splitPaths",
  "hidden",
  "parentTaskId",
  "coveredBy",
  "suggestionVersion",
  "carries",
] as const satisfies readonly (keyof RoomTask)[];
export type SpecKey = (typeof SPEC_KEYS)[number];
/** A field set to a value, or `null` to remove it. */
export type SpecPatch = { [K in SpecKey]?: RoomTask[K] | null };

export type Need =
  | { kind: "question"; requestId: string; text: string; options: string[]; recommended?: number }
  | { kind: "approval"; requestId: string; command: string; why: string }
  /** Deviation: the 3-failures rule (19.17) is a need with no request behind it. */
  | { kind: "failures"; reason: string; count: number };

export interface Outcome {
  sentence: string;
  /** At most 4. */
  bullets: string[];
  chips: Chip[];
}

export interface Routing {
  duck: "new" | "existing";
  duckId: string;
  lastWorkedAt?: number;
  reason: string;
  by: "decider" | "person";
  /** Deviation (L3 back-fill): a Task routed before WorkState; the hatch fact was never stored, so `duck` is "existing". */
  legacy?: true;
}

export type Status =
  | { k: "queued" }
  | { k: "working"; now?: string; ducklings: Duckling[] }
  | { k: "needsYou"; need: Need; ducklings: Duckling[] }
  | { k: "done"; outcome: Outcome }
  | { k: "failed"; reason: string }
  | { k: "dropped" };

export type WorkFact =
  | {
      t: "turn.started";
      session: string;
      seq: number;
      turnId: string;
      origin: TurnOrigin;
      text: string;
      at: number;
      /**
       * Deviation (how the Private check and `roomCards` flag come in): the mapper computes "roomCards is on and the Duck is
       * not Private" and states it here. Only an `outside` turn reads it. Absent means true.
       */
      admitOutside?: boolean;
    }
  | {
      t: "turn.ended";
      session: string;
      seq: number;
      turnId: string;
      outcome: TurnOutcome;
      reply?: string;
      /** Deviation: the text of the Duck's own Room post during this turn (the mapper looks it up); it is the outcome sentence. */
      ownPost?: string;
      at: number;
      /** Deviation: flag `taskPause` (19.17), stated by the mapper; it turns the failure count on. Absent means true. */
      taskPause?: boolean;
    }
  | {
      t: "step";
      session: string;
      seq: number;
      turnId: string;
      stepId: string;
      kind: StepKind;
      label: string;
      status: StepStatus;
      at: number;
    }
  | { t: "ducklings"; session: string; items: Duckling[]; at: number }
  | { t: "request"; session: string; id: string; need: Need | null; at: number }
  | { t: "task.made"; pond: string; task: string; spec: TaskSpec; at: number }
  /** The decider or a person routed the Task. `patch`: what the Room's row says about it (suggestion, routing line, place…), in the same write. */
  | { t: "routed"; task: string; route: Routing; patch?: SpecPatch; at: number }
  /**
   * A Task moved: `event` is a `moves.ts` TaskEvent, passed verbatim (the one way a Task's state and held flags change).
   * The actors send this; the effects it returns are theirs to run (start-waiting, start-soon, tell, interrupt).
   */
  | { t: "move"; task: string; event: TaskEvent; by?: Actor; at: number }
  /**
   * A row another writer wrote (the legacy card migrations, WorkUnits' ledger): WorkState adopts it as it is, writes no
   * `room_tasks` row (it is there) and makes no effect. Not a way to change a Task: every other writer sends facts.
   */
  | { t: "task.imported"; pond: string; task: RoomTask; at: number }
  /** An edit that is not a move: decisions, refusals, overlaps, place, split paths, milestones… (`SPEC_KEYS` lists the fields). */
  | { t: "spec"; task: string; patch: SpecPatch; at: number }
  /**
   * A person's action by name (go, answer, drop, pause…): the same moves as `move`, derived from the name, with the
   * refusal rules and `whoMay` checked, and `answer` leaving the Duck's need. One path: both run `runMoves`.
   */
  | { t: "act"; task: string; action: TaskAction; by: Actor; args?: ActArgs; at: number }
  | { t: "pr"; task: string; pr: PrFacts | null; at: number }
  | { t: "outcome"; task: string; outcome: Outcome; at: number }
  | { t: "tick"; at: number };

/** What the actor and the Room run after a commit. `settle-finish` (the `fb:` post) is gone: Squeak writes no Room lines; `done-now` is `react` + `titleDone`. */
export type WorkEffect = { task?: string; session?: string } & (
  | Exclude<TaskEffect, { type: "settle-finish" | "done-now" }>
  | { type: "react" }
  | { type: "titleDone" }
  | { type: "writeOutcome"; reply: string }
  | { type: "wake"; reason: "needsYou" | "duckling" }
);

export interface TaskView {
  id: string;
  pond: string;
  status: Status;
  held?: { paused?: true; stopped?: Actor; plan?: "proposed" | "approved" };
  routing?: Routing;
  origin: TurnOrigin["kind"];
  duckId?: string;
  sessionId?: string;
  /** Deviation: the PR the Task produced (`pr` fact), so the card can draw it. */
  pr?: PrFacts;
  version: number;
  changedAt: number;
}

export interface DuckView {
  id: string;
  pond: string;
  sessionId: string;
  working: boolean;
  now?: string;
  ducklings: Duckling[];
  need?: Need;
  taskId?: string;
  version: number;
  changedAt: number;
}

export type Change = { kind: "task" | "duck"; pond: string; id: string; version: number };

// ---- the records the reducer folds into (what a store keeps) ----

export interface TaskRec {
  /** The spec and the lifecycle flags, exactly the row `moves.ts` moves. */
  task: RoomTask;
  origin: TurnOrigin["kind"];
  routing?: Routing;
  outcome?: Outcome;
  /** The `outcome` fact has replaced the reply-sentence fallback (it does so once). */
  outcomeFinal?: boolean;
  /** Why a blocked Task is blocked, in plain words. */
  reason?: string;
  /** The Duck's turn finished but a Duckling still runs: the Task is done when the last one ends. */
  pendingEnd?: { reply?: string; ownPost?: string; taskPause: boolean; at: number };
  /** An outside Task anchors to its first turn, not to a Room post. */
  anchor?: { kind: "turn"; sessionId: string; turnId: string };
  pr?: PrFacts;
  version: number;
  changedAt: number;
}

export interface DuckRec {
  id: string;
  pond: string;
  sessionId: string;
  open?: { turnId: string; origin: TurnOrigin; taskId?: string };
  now?: { stepId: string; label: string };
  ducklings: Duckling[];
  need?: Need;
  version: number;
  changedAt: number;
}

export interface PondWork {
  pond: string;
  tasks: Record<string, TaskRec>;
  /** Keyed by chat session id. */
  ducks: Record<string, DuckRec>;
  /** Per session: the last timeline seq applied. */
  cursors: Record<string, number>;
  /** Facts about something this Pond does not know (counted, ignored). */
  unmatched: number;
  /** Facts a Task's rules refused (an illegal move, a refused action). */
  refused: number;
}

export const emptyPond = (pond: string): PondWork => ({
  pond,
  tasks: {},
  ducks: {},
  cursors: {},
  unmatched: 0,
  refused: 0,
});

// ---- the store port ----

export interface WorkRow {
  id: string;
  kind: "task" | "duck";
  pond: string;
  /** Duck rows: the chat; Task rows: the chat holding it, if any. */
  session?: string;
  version: number;
  changedAt: number;
  /** A JSON-able `TaskRec` or `DuckRec`. */
  data: TaskRec | DuckRec;
}

export interface WorkStorePort {
  /** One Pond's rows and per-session cursors. */
  load(pond: string): { rows: WorkRow[]; cursors: Record<string, number> };
  /** One transaction: the changed rows and the changed cursors. Throws to roll back (nothing is kept). */
  commit(rows: WorkRow[], cursors: Record<string, number>): void;
  /** Which Pond a chat, a Task or a Duck belongs to (and the Duck's id for a chat). undefined: unknown. */
  locate(ref: { session: string } | { task: string } | { duck: string }): { pond: string; duckId?: string } | undefined;
}
