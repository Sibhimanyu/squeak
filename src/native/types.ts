export type AgentKind = "claude" | "codex";

export type SessionStatus =
  | "idle"
  | "working"
  | "awaiting_approval"
  | "awaiting_plan"
  | "awaiting_answer"
  | "stopping"
  | "error";

/**
 * Names this engine wrote before its own vocabulary. The host writes only `SessionStatus` now, and native.db is
 * migrated, but readers accept these too: older data, and the released Mac app, still carry them.
 */
export type LegacySessionStatus = "needs_user_permission" | "needs_plan_response" | "needs_user_input" | "cancelling";

export type RequestKind = "tool" | "plan" | "question" | "command" | "file_change";

/** `edits`: file edits inside the chat's workspace (value `workspace`); only the `allowEditsForChat` decision creates one. */
export type AllowRuleKind = "tool" | "bash-exact" | "bash-prefix" | "edits";

export interface AllowRule {
  kind: AllowRuleKind;
  value: string;
}

export interface RuleRow extends AllowRule {
  id: string;
  sessionId: string;
  createdAt: string;
}

export interface Resolution {
  decision: "allow" | "deny";
  /** `session`: also keep an allow rule for this chat (the host derives or validates `rule`). */
  scope?: "session";
  rule?: AllowRule;
  message?: string;
  /** Answers to an AskUserQuestion, merged into the tool's input. */
  answers?: unknown;
  /** Who answered (21.8). Absent on a request answered before 21.8. */
  approver?: MessageAuthor;
}

/** What a client may answer a request with: `allowEditsForChat` = allow this and keep a rule for edits inside the workspace. */
export type ResponseDecision = Resolution["decision"] | "allowEditsForChat";

/** What a runner reports back to the host. */
export interface RunnerHooks {
  onAgentSessionId(id: string): void;
  /** A message to persist (the SDK / app-server message, verbatim). */
  onMessage(role: "agent" | "system", kind: string, payload: unknown): void;
  /** A partial stream chunk: emitted live, never stored. */
  onDelta(payload: unknown): void;
  onStatus(status: SessionStatus): void;
  /** True (and logged) when a rule of this chat already allows the request: ask nobody. */
  tryAutoAllow?(kind: RequestKind, payload: unknown): boolean;
  /** Resolves when a person answers. */
  onRequest(kind: RequestKind, payload: unknown): Promise<Resolution>;
  onTurnEnd(outcome: "idle" | "error", detail?: string): void;
  /** How many background tasks (async subagents, background shells) are alive; the chat stays working while > 0. */
  onBackground?(count: number): void;
  /** How many foreground helpers (Agent/Task calls the turn is blocked on) run now; a steer cannot be taken in until they end. */
  onForegroundHelpers?(count: number, oldest?: string): void;
  /** The chat's context usage as the agent reports it (Codex); null when emptied. */
  onContext?(context: { used: number; limit: number; percent: number } | null): void;
  /** The process behind the runner is gone (not called after close()). */
  onExit(error?: Error): void;
  /** The agent took in these pushed messages (by the uuid `steer` reported); a steer's card leaves the pending stack. */
  onConsumed?(uuids: string[]): void;
  /**
   * Before an edit tool touches these files (paths as the agent gave them): a reason to refuse, or null to go ahead.
   * Folder Ponds use it for per-file locks between Ducks.
   */
  guardEdit?(files: string[]): string | null;
  /** Before any tool runs (its name): a plain reason when the chat's role does not allow its kind, or null to go ahead. */
  guardTool?(toolName: string): string | null;
}

/** The process exited before it started, while it was meant to resume an agent session. */
export class ResumeFailedError extends Error {
  constructor(detail?: string) {
    super(detail ? `Resume failed: ${detail}` : "Resume failed");
    this.name = "ResumeFailedError";
  }
}

export interface Runner {
  readonly canSteer: boolean;
  /** `after`: the turn's start snapshot; the agent is started in parallel but must not see the message before it. */
  send(text: string, options?: { after?: Promise<void> }): Promise<void>;
  /** Add to the running turn. False when there is nothing to steer. */
  steer(text: string): Promise<boolean>;
  /** The id the last accepted `steer` was pushed under, matched later by `onConsumed`. Absent: taken in at once. */
  readonly lastSteerUuid?: string | undefined;
  /** Start the agent process now, before any message (optional: Claude only). */
  warm?(): Promise<void>;
  interrupt(): Promise<void>;
  /** Stop one background helper by the agent's own task id (Claude only; Codex has none). */
  stopTask?(taskId: string): Promise<void>;
  /** The agent's own compaction of its context (Codex: `thread/compact/start`). Absent: send `/compact` as text. */
  compact?(): Promise<void>;
  setPermissionMode(mode: string): Promise<void>;
  /** Switch model (and effort) for the turns that follow; a running turn is untouched. */
  setModel?(model: string, effort?: string | null): Promise<void>;
  close(): Promise<void>;
  /** When the agent process now running started (ms), 0 with none: helpers from an earlier process are gone. Claude only. */
  processSince?(): number;
  /** Whether the agent is mid-turn or has streamed lately (optional: Claude only). */
  activity?(): { busy: boolean; lastAt: number; toolOpen?: boolean };
}

export interface SessionRow {
  id: string;
  workspaceId: string | null;
  cwd: string;
  agent: AgentKind;
  agentSessionId: string | null;
  title: string | null;
  model: string;
  effort: string | null;
  permissionMode: string;
  status: SessionStatus;
  createdAt: string;
  updatedAt: string;
  lastTurnEndedAt: string | null;
  prunedThrough: number;
  /** When the person archived the chat; null when it is in the list. An archived chat has no running agent. */
  archivedAt: string | null;
  /** While the chat is failed: when the person opened or dismissed that failure; absent until then. */
  errorSeenAt?: string;
  /** Added by the host: this chat needs the person, and why (`fleet/needs-you.ts`, the one rule); absent when it does not. */
  needsYou?: { reason: "approval" | "question" | "looping" | "stalled" | "failed"; text?: string };
  /** Room v3, added by the host: the sidebar caption ("now: Running swift test…", "Needs you: approval", "Done · PR #214 merged"). Additive. */
  caption?: string;
  /** True when the title was made by Squeak, not typed by the person. */
  titleAuto?: boolean;
  /** The git branch this chat works on (denormalised from its workspace); absent in Main or a plain folder. */
  branch?: string;
  /** The duck this chat belongs to (host-side only: the /state FleetSession is built in src/fleet); absent before it has one. */
  duckId?: string;
  /** That duck's colour seed (`ducks.colour_seed`): every surface draws the Duck's colour from it, never from a chat id. Absent with no duck. */
  colourSeed?: string;
  /** Background work the agent still has running (added by the host; absent when none). */
  background?: { count: number };
  /** Background helpers ("ducklings"): the chat is ready while they run (added by the host; absent when none). */
  ducklings?: import("./ducklings.js").Ducklings;
  /** Added by the host: background helpers keep the chat working although its turn ended (`helpersKeepWorking`). Absent otherwise. */
  helpersWorking?: boolean;
  /** Added by the host: a turn runs, is settling, or the agent streamed in the last 30 s. Restarts must wait on it. */
  busy?: boolean;
  /**
   * Added by the host: the chat's status by the one rule (`shared/chat-status.ts` `classify`), beside the old
   * `needsYou`/`busy`/`helpersWorking` (which stay as they are). `status` is taken by the native status string.
   * `needsYou.reason` may be `plan`, which the old `needsYou` never carries.
   */
  chatStatus?: import("../shared/chat-status.js").ChatStatusWire;
  /** Added by the host: how full the context window is; absent when unknown. */
  context?: { used: number; limit: number; percent: number };
  /** Added by the host when the chat is very large (slow, may fail): the Mac offers a new thread. Absent otherwise. */
  /** Added by the host: the last turn failed by a lost connection, so "Try again" can resend it. Absent otherwise. */
  retryable?: boolean;
  /** Added by the host: the chat's folder (its Stream's working copy) is gone, so no agent can start there. Absent otherwise. */
  streamMissing?: import("./stream-missing.js").StreamMissing;
  large?: { reason: "context"; transcriptBytes: number | null; compacting?: boolean };
  /** Added by the host for Claude chats: context tokens at which the chat compacts itself; null = automatic compaction is off. */
  autoCompactAt?: number | null;
}

export interface MessageRow {
  seq: number;
  sessionId: string;
  role: "user" | "agent" | "system";
  kind: string;
  payload: unknown;
  createdAt: string;
  /** Who wrote a user message that came from someone else through a pond; absent for the owner's own. */
  author?: MessageAuthor;
}

/** Who wrote a chat item (21.8). No author at all reads as the owner (`authorKindOf`). */
export type AuthorKind = "person" | "duck" | "room" | "owner";

export interface MessageAuthor {
  id: string;
  name: string;
  /** Absent on an author written before 21.8: a person (a pond member). */
  kind?: AuthorKind;
}

/** The kind of whoever wrote a chat item: an item with no author is the owner's own. */
export const authorKindOf = (item: { author?: MessageAuthor | undefined }): AuthorKind =>
  item.author ? (item.author.kind ?? "person") : "owner";

export interface RequestRow {
  id: string;
  sessionId: string;
  kind: RequestKind;
  payload: unknown;
  createdAt: string;
  resolvedAt: string | null;
  resolution: Resolution | null;
}

export interface QueueRow {
  id: string;
  sessionId: string;
  text: string;
  createdAt: string;
  /** A pond member's message waiting its turn keeps its author. */
  author?: MessageAuthor;
  /** Being edited on a surface: not sent until released. */
  held?: boolean;
  /** The composer that sent it: carried to the timeline so its optimistic row reconciles. */
  clientNonce?: string;
  /** Sent from the pond's room: the turn it starts is a room turn. */
  room?: true;
}

/** What is waiting beside a chat's running turn: a queued message, or a steer the agent has not taken in yet. */
export interface PendingItem {
  id: string;
  text: string;
  state: "queued" | "steering" | "sending";
  createdAt: string;
  held?: boolean;
  /** A steer's row in the transcript (shown only once it is consumed). */
  seq?: number;
  /** A steer the agent cannot take in yet because the turn is blocked on a foreground helper. */
  waitingFor?: "helper";
  /** The oldest running foreground helper's short label, beside `waitingFor`. */
  helper?: string;
  /** The steer can be delivered now through `POST /sessions/:id/pending/:itemId/send-now` (it waits on a helper). */
  canSendNow?: true;
  author?: MessageAuthor;
}

export interface ProjectRow {
  id: string;
  name: string;
  rootPath: string;
  defaultBranch: string;
  /** `git`: a repository (streams, changes, checkpoints). `folder`: any folder, no version history until turned on. */
  kind: ProjectKind;
  createdAt: string;
}

export type ProjectKind = "git" | "folder";

export interface WorkspaceRow {
  id: string;
  projectId: string;
  name: string;
  path: string;
  branch: string;
  state: WorkspaceState;
  /** First of a block of ten ports reserved for this workspace's scripts (SQUEAK_PORT). */
  port: number | null;
  createdAt: string;
  /** What the stream is called on screen ("Detached HEAD Duck"); a prettified `name` when it never had one. */
  title: string;
}

export type WorkspaceState = "setting_up" | "ready" | "setup_failed" | "archived";

export type MergeMethod = "squash" | "merge" | "rebase";

export const GIT_ACTIONS = [
  "create-pr",
  "commit-push",
  "fix-errors",
  "resolve-conflicts",
  "review",
  "pull-latest",
  "changelog",
] as const;
export type GitAction = (typeof GIT_ACTIONS)[number];

/** What a project stores itself; null/absent means "use the default" (or conductor.json for scripts). */
export interface ProjectSettingsRow {
  projectId: string;
  setupScript: string | null;
  runScript: string | null;
  archiveScript: string | null;
  branchPrefix: string | null;
  mergeMethod: MergeMethod | null;
  /** A model for Review: when set, the review runs in a new chat with it. */
  reviewModel: string | null;
  reviewEffort: string | null;
  /** Clone dependency folders into a new stream (copy-on-write). null = the default, on. */
  cloneDependencies: boolean | null;
  /** Context tokens at which a Claude chat compacts itself. null = the default (200k), 0 = off. */
  autoCompactTokens: number | null;
  /** Room Tasks: a person taps Go before a routed Task starts. null = the default, off (Tasks start at once). */
  askBeforeStarting: boolean | null;
  /** Room Tasks: how many Ducks may work at once; more Tasks wait in line. null = the default, 4. */
  maxWorkingDucks: number | null;
  prompts: Partial<Record<GitAction, string>>;
}

/** One user message and the agent's work on it; the checkpoints are commit ids under refs/squeak-checkpoints. */
export interface TurnRow {
  sessionId: string;
  n: number;
  text: string;
  startSeq: number;
  endSeq: number | null;
  startCommit: string | null;
  endCommit: string | null;
  createdAt: string;
}
