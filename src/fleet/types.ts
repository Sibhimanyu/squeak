/**
 * The fleet model: one normalized view of every coding agent session on this
 * Mac, regardless of who launched it.
 *
 * The bridge used to only know about sessions Conductor spawned, because those
 * were the only ones it had a pipe to. A session started by hand in a terminal
 * was invisible even though its transcript sits on the same disk. The fleet
 * layer reads those transcripts, so "what is running right now" stops being a
 * question only Conductor can answer.
 */

import { classify } from "../shared/chat-status.js";
import type { GitState } from "./git-state.js";
import type { WorkflowProgress, WorkflowStatus } from "../workflows/types.js";

export type AgentKind = "claude" | "codex";

/**
 * Who started the session. Decides which actions we can offer for it.
 *
 * `squeak` is a chat Squeak's own session host runs (src/native/); its row is the authority, like Conductor's.
 * Only `mergeObservations` assigns `conductor`, and only when a Conductor row
 * joins: a transcript can say it was driven through an SDK (`sdk`), but so
 * are Superset's, gstack's and every other harness's, so it cannot say whose.
 */
export type SessionOrigin = "conductor" | "terminal" | "ide" | "desktop" | "cowork" | "sdk" | "squeak" | "unknown";

export type FleetState =
  /** A turn is in flight. */
  | "working"
  /** Blocked: the agent asked permission to run something. */
  | "awaiting_approval"
  /** Blocked: the agent asked the human a question. */
  | "awaiting_input"
  /** The turn ended cleanly and nobody has looked at it yet. */
  | "finished"
  /** The turn ended badly. */
  | "error"
  /** Alive but nothing has happened for a while. */
  | "idle";

export const BLOCKED_STATES: ReadonlySet<FleetState> = new Set<FleetState>(["awaiting_approval", "awaiting_input"]);

export function isBlockedState(state: FleetState): boolean {
  return BLOCKED_STATES.has(state);
}

/**
 * Wants a person right now: blocked, or finished on a question put to them
 * ("Want me to open a PR?"). The one rule every surface counts "needs you" by,
 * so the duck, the radar, the Mac app and the phone cannot disagree. A session
 * that asks stays `finished`, so replying to it is allowed (a blocked Conductor
 * chat refuses one); only the word and the colour say it is waiting.
 */
export function needsYou(
  session: Pick<FleetSession, "state" | "asks"> &
    Partial<Pick<FleetSession, "looping" | "retired" | "hostState" | "errorSeenAt">> & {
      /** The caller measured that the turn is hanging (`isStalled`). */
      stalled?: boolean | undefined;
      /** When the chat last changed (ISO); with `nowMs`, ages an unseen failure out after 24 h. */
      updatedAt?: string | null | undefined;
    },
  /** The clock. Failures and stalls count only where the caller passes it (spec 01: they count everywhere). */
  nowMs?: number,
): boolean {
  return classifyChat(session, nowMs).needsYou !== undefined;
}

function classifyChat(session: Parameters<typeof needsYou>[0], nowMs: number | undefined): ReturnType<typeof classify> {
  const measured = nowMs !== undefined;
  return classify(
    {
      status: session.state,
      asks: session.asks,
      looping: session.looping,
      retired: session.retired,
      hostState: session.hostState,
      // Without a clock a failure or stall is not judged here, so the answer is what it always was.
      stalled: measured ? session.stalled : undefined,
      errorSeenAt: measured ? session.errorSeenAt : "unjudged",
      updatedAt: session.updatedAt,
    },
    { nowMs: nowMs ?? 0 },
  );
}

/**
 * Working, and repeating the same failing step (looping.ts reads it off the transcript tail). The daemon puts it
 * under Needs you: the agent will not get out of it alone. Clears with the flag, or when the session stops working.
 */
export function isLoopingSession(
  session: Pick<FleetSession, "state"> & Partial<Pick<FleetSession, "looping" | "retired" | "hostState">>,
): boolean {
  return classify({ ...session, status: session.state }, { nowMs: 0 }).needsYou?.reason === "looping";
}

/**
 * What a source declares about itself, so generic fleet logic asks the rules rather than naming the source.
 * Absent on every source that is only inferred from files (transcripts, rollouts, processes).
 */
export interface SourceRules {
  /** What surfaces call the source ("Conductor"). */
  label?: string;
  /**
   * The source knows a session's status first-hand, so where it exists it beats a transcript's inference. The
   * highest `precedence` wins a group; `graceMs` is how far behind the transcript its "working" may be and hold.
   */
  authoritative?: { precedence: number; graceMs: number };
  /** The host keeps its own warm processes, so a live process says nothing about a quiet chat. */
  hostManagedLiveness?: boolean;
  /** A finish may push and a reply can be sent (the host has a replier). */
  actionable?: boolean;
}

/**
 * A session as one observer sees it. Observers never merge with each other;
 * the monitor does that, so each observer stays independently testable.
 */
export interface ObservedSession {
  /** Stable across polls. `${source}:${sourceId}`. */
  key: string;
  /** Which observer saw it: a built-in source, or an add-on host's ("conductor"). */
  source: string;
  agent: AgentKind;
  origin: SessionOrigin;
  /** Identifier within the observer's own namespace. */
  sourceId: string;
  /**
   * The agent's own session id. Conductor stores the same value, so this is
   * what lets a transcript-discovered session and a Conductor row be
   * recognised as one session — and how a hook event finds its way back.
   */
  agentSessionId: string | null;
  conductorSessionId: string | null;
  /** Conductor's workspace for the chat, which is what its sidebar links by. */
  conductorWorkspaceId?: string | null;
  /** The host app that runs this session ("conductor"); absent for a session no host owns. Generic twin of the conductor* fields. */
  hostId?: string;
  /** The session's id inside its host (`conductorSessionId` today). */
  hostSessionId?: string | null;
  /** The host's workspace for the session (`conductorWorkspaceId` today). */
  hostWorkspaceId?: string | null;
  /** What the observed source declares about itself; on a merged session, the host's. */
  rules?: SourceRules;
  cwd: string | null;
  /**
   * Conductor's workspace folder, for a Conductor chat. `cwd` is where the agent is now, which moves when it `cd`s
   * into a subfolder; this does not.
   */
  workspaceRoot?: string | null;
  repoName: string | null;
  /** A native chat's project id (`projects.id`), what a pond is matched on; other sources have none. */
  projectId?: string;
  /** A native chat's stream title ("Detached HEAD Duck"), what people read instead of its folder slug; absent elsewhere. */
  workspaceTitle?: string;
  branch: string | null;
  /** A native chat's duck (`ducks.id`), when ducks own their branch; absent elsewhere. */
  duckId?: string;
  /** That duck's name (its own, else its chat's title), for a card's "Duck · branch". */
  duckName?: string;
  /** "off" when that duck is closed (absent = open); only for a native chat with a duck. */
  duckClosed?: true;
  /** The chat works in the pond's own folder (Main), not on a branch. Set with `duckId`. */
  onMain?: true;
  title: string | null;
  state: FleetState;
  /** Human-readable "what is it doing / waiting on", shown on the card. */
  detail: string | null;
  lastActivityAt: string;
  /** Squeak's own chats: when the person opened or dismissed this chat's failure (`needs-you.ts`); absent = not yet. */
  errorSeenAt?: string;
  transcriptPath: string | null;
  /**
   * Share of the context window consumed, 0-100. Only Conductor reports this;
   * a transcript cannot tell you how close a session is to compacting.
   */
  contextPercent: number | null;
  /**
   * The workspace has been marked done, canceled, or archived. Such a session
   * should not keep asking to be reviewed.
   */
  retired: boolean;
  /**
   * When the person archived this thread in Squeak (archived-sessions.ts): hidden in Squeak only, so it is also
   * `retired`. Absent for a thread in the lists.
   */
  archivedAt?: string;
  /**
   * The chat's own tab is closed in Conductor (`is_hidden`). Only Conductor reports it; a transcript
   * cannot, so it is undefined for anything Conductor does not hold. A closed chat is also `retired`.
   */
  closed?: boolean;
  /**
   * The workspace is archived, done or canceled: `retired` without counting a closed chat, so the phone
   * can still list a chat whose tab was closed in a workspace that lives on.
   */
  workspaceRetired?: boolean;
  /**
   * Branch to measure unpushed work against when the session's branch has no
   * upstream, which is the normal state of a fresh Conductor branch.
   */
  baseRef: string | null;
  /**
   * What this session has cost so far, when the agent reports it locally.
   * Only Claude Code does — Codex's spend shows up as account-wide quota
   * instead, in FleetSnapshot.codexUsage, not per session.
   */
  costUsd: number | null;
  /**
   * What the turn is waiting on, per the transcript's last entry (Claude
   * only): a running tool, the model, or an API retry; null once it ended.
   * Waited since `lastActivityAt` of the transcript observation.
   */
  waitingOn?: "model" | "api" | "tool" | null;
  /** Conductor says `waiting`: the turn ended, background work it started is alive. Still `working` by default. */
  conductorWaiting?: boolean;
  /** A Squeak chat's background helpers (async subagents, background shells), from the session host. Never holds its state. */
  ducklings?: FleetDucklings;
  /**
   * A Squeak chat whose own turn ended while helpers still run: `state` stays `working` (no finish push until the last
   * worker's follow-up turn ends), but it is not busy itself. Surfaces draw a still mark, no Working line, no Stop.
   * Also set while the turn is open but only a foreground duckling works (Claude waits on it): `ducklings.onlyDucklings`.
   * Absent otherwise; old surfaces ignore it and read `working`.
   */
  backgroundOnly?: boolean;
  /** When the transcript's last entry was written, which `waitingOn` has waited since. */
  waitingSince?: string | null;
  /** The same failing step repeated in the current turn (looping.ts), from the transcript tail. */
  looping?: LoopingStep | null;
  /**
   * The model the chat runs, as a display name ("Opus 5.5 · 1M"). Only Conductor's own row says; a
   * transcript's model is not read, so it is absent for terminal agents.
   */
  model?: string | null;
  /** The thinking level in words ("Medium", "Extra high"), when Conductor stores one for the chat's model. */
  effort?: string | null;
  /** Fast mode is on for the chat. Absent when off or unknown. */
  fast?: boolean;
  /**
   * The same as Conductor stores it (`opus-5-5-1m`, `high`), for a picker that changes it; absent when
   * Conductor stores no model for the chat.
   */
  modelId?: string;
  effortId?: string;
  /**
   * The request a Squeak-native session is blocked on (src/native/): its id, what it is, and a short
   * summary. Only the native observer sets it; a card's Allow / Deny is bound to this id.
   */
  nativeRequest?: NativeRequestSummary | null;
}

/** One step an agent (or its duckling) keeps repeating while it keeps failing. */
export interface LoopingStep {
  /** Normalised tool + input: the episode's identity, so a push goes out once per step. */
  key: string;
  /** Short plain label, e.g. `Run npm test`. */
  label: string;
  /** Failures in a row, at least 3. */
  count: number;
  /** Timestamp of the first failure in the run. */
  since: string;
  /** Set when a duckling (subagent) is the one looping. */
  duckling?: boolean;
}

export interface NativeRequestSummary {
  id: string;
  kind: "tool" | "plan" | "question" | "command" | "file_change";
  summary: string;
}

/** A session after the monitor has merged observers, hooks, and liveness. */
export interface FleetSession extends ObservedSession {
  pid: number | null;
  alive: boolean;
  /** What the working tree actually looks like. Read lazily, so often null. */
  git: GitState | null;
  /** Set when a hook told us the state rather than us inferring it. */
  /** `host` is a host app's own row (the Conductor add-on's), the authority where it exists. */
  stateSource: "hook" | "transcript" | "host" | "squeak";
  /**
   * What the host's own row says, for a session a host app runs; null otherwise.
   * While it says working, nothing else may call the turn finished.
   */
  hostState?: FleetState | null;
  /** The transcript's own state, kept only for a `conductorWaiting` chat (see `resolveWaiting`). */
  transcriptState?: FleetState;
  /**
   * Set when the session is directing a product that is waiting on the
   * human for one of its own calls (src/workflows/: RasanAI's pick a
   * story, pick a look…). The state is then `awaiting_input`.
   */
  workflow?: WorkflowStatus | null;
  /** Where the film stands, waiting or working (read-only; answers stay gated on `workflow`). */
  workflowProgress?: WorkflowProgress | null;
  /**
   * Set only while the session is `finished` and its last message closes on a question put to the person
   * ("Want me to open a PR?"): that question, clipped. The agent is waiting on an answer, so every surface
   * treats it as needing you. Gone as soon as a new turn starts, because the state leaves `finished`.
   */
  asks?: string | null;
}

export type AttentionKind =
  | "blocked_approval"
  | "blocked_question"
  /** The turn ended on a question for the person: finished, but waiting on an answer. */
  | "asked_question"
  /** Working, but the model has not answered for far longer than it ever takes. */
  | "stalled"
  /** Working, but repeating the same failing step again and again (looping.ts). */
  | "looping"
  | "errored"
  | "finished_unreviewed"
  | "context_pressure";

export interface AttentionItem {
  session: FleetSession;
  kind: AttentionKind;
  /** Higher wins. Drives radar ordering and which card gets pushed first. */
  score: number;
  /** When the session entered the state that needs attention. */
  since: string;
}

/** A normalized hook callback, whatever agent it came from. */
export interface HookEvent {
  agent: AgentKind;
  event: string;
  sessionId: string | null;
  cwd: string | null;
  transcriptPath: string | null;
  message: string | null;
  toolName: string | null;
  receivedAt: string;
}

/** One background helper of a Squeak chat (the contract in `.context/ducklings/CONTRACT.md`). */
export interface FleetDuckling {
  id: string;
  kind: "agent" | "shell";
  title: string;
  model?: string;
  /** `unknown`: it was running and nothing says how it ended (the host restarted); listed, never dropped. */
  status: "running" | "done" | "failed" | "stopped" | "unknown";
  startedAt: string;
  endedAt?: string;
  /** For `unknown`: the last time anything about it was seen. */
  lastSeenAt?: string;
  summary?: string;
  /** When the agent took the report in; absent until then. */
  reportedAt?: string;
  /** A timer-only shell (`sleep 600`): the Duck's own wait, ending at `until`. Never counted as running. */
  wait?: { until: string };
}

export interface FleetDucklings {
  running: number;
  items: FleetDuckling[];
  /** The host says the chat's open turn waits on a foreground duckling and Claude itself does nothing (`DucklingOnlyTracker`). */
  onlyDucklings?: boolean;
}
