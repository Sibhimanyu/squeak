import fs from "node:fs";
import { NO_PROJECT_HERE } from "../native/chat-starter.js";
import type { HostEvent } from "../native/host.js";
import type { TurnOrigin } from "../shared/timeline-event.js";
import { CanvasError, isCanvasDir, packCanvasBundle } from "../native/canvases.js";
import type {
  MessageRow,
  RequestRow,
  Resolution,
  SessionRow,
  SessionStatus,
  LegacySessionStatus,
} from "../native/types.js";
import { type Actor, decide, QUEUED_NOT_YOURS } from "../shared/pond-policy.js";
import { ASK_DEFAULT_URGENCY, type AskUrgency } from "../shared/pond-wire.js";
import { Normalizer } from "./normalize.js";
import {
  FlotillaError,
  DUCK_HISTORY_MS,
  KEEP_EVENTS,
  ARTIFACT_ID,
  MAX_ARTIFACT_BYTES,
  MAX_ARTIFACT_ITEMS,
  MAX_DIFF_RESULT_BYTES,
  type SharedArtifact,
  MAX_PATHS,
  MAX_TEXT,
  type CommandDoc,
  type DiffResult,
  type ChangedFiles,
  type PondThread,
  type ThreadEvent,
  type ThreadEventBody,
  type ThreadNeedsYou,
  type ThreadState,
} from "./types.js";
import type { TimelineEvent } from "../native/timeline.js";
import type { CommandOutcome, FlotillaService, StartRequest, VerifiedCommand } from "./service.js";

/** The small port between ponds and the session host: what the bridge reads, and what a member's command may do. */
export interface HostPort {
  onEvent(listener: (event: HostEvent) => void): () => void;
  getSession(id: string): SessionRow | null;
  messagesAfter(id: string, seq: number, limit: number): MessageRow[];
  openRequests(id: string): RequestRow[];
  send(
    id: string,
    text: string,
    options: { mode: "queue" | "steer"; origin: TurnOrigin; author?: { id: string; name: string } },
  ): Promise<{ queued: boolean }>;
  respond(requestId: string, resolution: Resolution): void;
  /**
   * 21.12b: the chat's waiting messages and what a Member may do to them (the session host's, 21.11). Without them this
   * Mac refuses `withdraw`, `edit-queued` and `steer-queued`. The host re-checks the sender itself.
   */
  queue?(id: string): Array<{ id: string; author?: { id: string; name: string; kind?: string } | undefined }>;
  removeQueued?(id: string, queueId: string, by?: QueuedBy): void;
  editQueued?(id: string, queueId: string, patch: { text: string }, by?: QueuedBy): void;
  steerQueued?(id: string, queueId: string, by?: QueuedBy): Promise<void>;
  /** Ends the chat's running turn (the Stop button). Without it this Mac refuses a `stop` command. */
  stop?(id: string, by?: string): Promise<void>;
  /** A Squeak note in the chat, so the starter's own transcript says who sent what. */
  note(id: string, text: string, by: string): void;
  /** While a member's work runs, nothing is auto-allowed by the chat's rules. */
  setGuestTurn(id: string, on: boolean): void;
  /** A file's diff (or all), and what changed; null when the workspace cannot say. */
  diff?(id: string, file: string): Promise<string | null>;
  changes?(id: string): Promise<ChangedFiles | null>;
  /** The chat's workspace name and branch (native.db `workspaces`), when it has one. */
  workspace?(id: string): { name: string; branch: string } | null;
  /** The newest turns of the chat's timeline log (an older host has none). */
  timelineTail?(id: string): TimelineEvent[];
  /** The chat's Duck: its name (null before it has one) and whether it is Open (an older host says nothing). */
  duck?(id: string): { name: string | null; open: boolean; id?: string };
  /** The project a chat belongs to (its stream's, else the folder's); null when none. An older host cannot say. */
  projectOf?(sessionId: string): string | null;
  /** The project's chats that are open (not archived, Duck open), newest first. An older host cannot say. */
  openChats?(projectId: string): string[];
}

/** Most chats shared at once when a Pond goes onto the Owner's devices (newest first): each is a relay write, one at a time. */
export const DEVICE_CHATS_MAX = 25;

/** Who changes a queued message: a Member as a person; the Owner's own device as the owner (who may change any). */
export interface QueuedBy {
  id: string;
  name: string;
  kind: "person" | "owner";
}

/** Said when a Member changes a queued message that is not theirs. */
export { QUEUED_NOT_YOURS };
/** Said when the queued message is not waiting any more (it started, was withdrawn, or never was). */
export const QUEUED_GONE = "That message is no longer waiting.";

/** One artifact the owner's Mac may hand over: `path` is absolute and stays here, `id` is the wire id. */
export interface ShareableArtifactRow extends SharedArtifact {
  id: string;
  absPath: string;
}

/** What sending a message to a thread says: where it is now, and one sentence for it. */
export interface SendResult {
  ok: boolean;
  /** Kept for older apps: true when it is waiting (behind a turn, or for the starter's Mac). */
  queued: boolean;
  state: "queued" | "sent" | "refused";
  line: string;
}

/** The refusal reasons a person can read and act on, as sentences; anything else is not said to the pond. */
function plainRefusal(reason: string | undefined): string | null {
  if (!reason) return null;
  if (reason.includes("without asking")) return "turned away a message: this thread runs without asking";
  if (reason === "expired") return "let a message lapse: this Mac was away";
  if (reason === "that thread is private") return "turned away a message: that thread is now private";
  if (reason === "too many threads started this hour") return "turned away a new thread: too many started this hour";
  return null;
}

export interface BridgeOptions {
  flushMs?: number;
  now?: () => number;
  /**
   * Starts a chat on this Mac in the pond's project (its folder: Main for a git pond) for a member who asked, and returns
   * its session id; null when the project is not here. Without it this Mac refuses `start`.
   */
  startChat?: (
    projectId: string,
    spec: { text: string; agent: "claude" | "codex"; model: string; permissionMode: string; main: true },
  ) => Promise<{ sessionId: string } | null>;
  /**
   * The owner's artifacts a member may be handed (outputs only; see `Artifacts.shareable`): each with the absolute path
   * that never leaves this Mac. Without it this Mac answers `artifacts` with an empty list.
   */
  artifacts?: (projectId: string, privateSessionIds: ReadonlySet<string>) => Array<ShareableArtifactRow>;
  /** The permission mode a member's thread starts in (the owner's default); `bypassPermissions` is never honoured. */
  permissionModeFor?: (pondId: string) => string | undefined;
  /**
   * Tells the bridge when a chat's Duck may have changed (renamed, closed or opened): subscribes the callback and
   * returns the unsubscribe. Without it the thread document waits for the next title, mode or status event.
   */
  ducks?: (onChange: (sessionId: string) => void) => () => void;
  /**
   * Tells the bridge when a chat has just started on this Mac: subscribes the callback and returns the unsubscribe. A Pond on
   * "On my devices" shares each new chat of its project. Without it only the chats that exist when the Pond goes there are shared.
   */
  chatStarted?: (onStarted: (sessionId: string) => void) => () => void;
  /** How long a started chat waits before it is shared on its own (the start route shares the chats it makes itself). Default 1500 ms. */
  autoShareDelayMs?: number;
  /** When set, the open Ducks of the Owner's shared Ponds are shared once this long after start (see `backfillPeoplePonds`). */
  backfillPeopleMs?: number;
}

// "cancelling" is the old name of "stopping", still read for older data.
const stateOf = (status: SessionStatus | LegacySessionStatus): ThreadState =>
  status === "working" || status === "stopping" || status === "cancelling"
    ? "working"
    : status === "error"
      ? "error"
      : status === "idle"
        ? "idle"
        : "waiting";

interface Tracked {
  pondId: string;
  threadId: string;
  normalizer: Normalizer;
  pending: ThreadEventBody[];
  state: ThreadState;
  /** What a waiting chat is waiting on, so members know whether they may answer. */
  waitingFor?: "approval" | "question";
  /** The shared reason the chat needs the person (a plan is told apart from an approval), for the Duck document. */
  needsYou?: ThreadNeedsYou;
  /** How soon the person is needed (13.7c) while a question waits: written to the Duck document's `status`. */
  urgency?: AskUrgency;
  /** The Room has a question for the person that no host request carries (a typed ask, or one in the reply's words). */
  typed?: boolean;
}

/** What the bridge needs to know of the Room's ask for a chat (`RoomThread.ask`). */
export interface RoomAskNote {
  urgency: AskUrgency;
}

/**
 * Host events for shared threads out to the pond (normalized, batched at 250 ms, a seq per thread), and members'
 * commands in through the host's normal send path. Off unless it is created: with Flotilla off nothing here runs.
 */
export class FlotillaBridge {
  private readonly tracked = new Map<string, Tracked[]>();
  /** Who sent a text a member asked for, matched to the `user` row the host writes for it. */
  private readonly sent = new Map<string, Array<{ text: string; by: string; byName: string }>>();
  private timer: NodeJS.Timeout | null = null;
  private chain: Promise<void> = Promise.resolve();
  private detach: Array<() => void> = [];
  private readonly flushMs: number;
  private readonly now: () => number;
  private readonly options: BridgeOptions;
  private backfillTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly service: FlotillaService,
    private readonly host: HostPort,
    options: BridgeOptions = {},
  ) {
    this.options = options;
    this.flushMs = options.flushMs ?? 250;
    this.now = options.now ?? Date.now;
  }

  start(): void {
    this.detach.push(this.host.onEvent((e) => this.onHostEvent(e)));
    const pass = (pondId: string): Promise<unknown> => this.runCommands(pondId);
    const republish = (pondId: string, threadId: string): void =>
      void this.syncThread(pondId, threadId).catch(() => undefined);
    const visibility = (pondId: string, threadId: string, isPrivate: boolean): void => {
      if (!isPrivate) void this.backfill(pondId, threadId).catch(() => undefined);
    };
    // The Owner's own Duck is just theirs; a Member's, started at once under `startDucks: members`, keeps its requester.
    this.service.setOwnerStarter((pondId, request) =>
      this.startFor(pondId, request, request.memberId === this.service.me.id),
    );
    // An access request the Owner allowed: the Member's Duck starts with their message, or their message reaches the Duck.
    this.service.setReplayer({
      start: (pondId, request) => this.startFor(pondId, request),
      message: (pondId, request) => this.deliverAllowed(pondId, request),
    });
    this.service.on("pass", pass);
    this.service.on("republish", republish);
    this.service.on("visibility", visibility);
    this.detach.push(
      () => this.service.off("pass", pass),
      () => this.service.off("republish", republish),
      () => this.service.off("visibility", visibility),
      () => this.service.setOwnerStarter(null),
      () => this.service.setReplayer(null),
    );
    if (this.options.ducks) this.detach.push(this.options.ducks((sessionId) => this.noteDuck(sessionId)));
    this.service.setDevicesPort({ shareChats: (pondId) => this.shareChatsToDevices(pondId) });
    this.detach.push(() => this.service.setDevicesPort(null));
    if (this.options.chatStarted)
      this.detach.push(this.options.chatStarted((sessionId) => this.onChatStarted(sessionId)));
    for (const { pondId, threadId } of this.service.ownThreads()) this.track(pondId, threadId);
    // Ponds are read from the cloud a moment after start: the backfill runs once they are known, never blocking start.
    if (this.options.backfillPeopleMs !== undefined) {
      this.backfillTimer = setTimeout(
        () => void this.backfillPeoplePonds().catch(() => undefined),
        this.options.backfillPeopleMs,
      );
      this.backfillTimer.unref?.();
    }
  }

  stop(): void {
    for (const off of this.detach) off();
    this.detach = [];
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.backfillTimer) clearTimeout(this.backfillTimer);
    this.backfillTimer = null;
  }

  private track(pondId: string, threadId: string): void {
    const local = this.service.localThread(pondId, threadId);
    if (!local) return;
    const list = this.tracked.get(local.sessionId) ?? [];
    if (!list.some((t) => t.threadId === threadId)) {
      list.push({ pondId, threadId, normalizer: new Normalizer(), pending: [], state: "idle" });
      this.tracked.set(local.sessionId, list);
    }
  }

  /** Publishes a host chat to a pond as a thread and backfills what it already said. */
  async share(
    pondId: string,
    sessionId: string,
    options: {
      private?: boolean;
      mode?: "own" | "shared";
      title?: string;
      requester?: { memberId: string; requestId: string; name: string };
    } = {},
  ): Promise<PondThread> {
    const session = this.host.getSession(sessionId);
    if (!session) throw new FlotillaError("no such chat", 404);
    const workspace = session.workspaceId ? this.host.workspace?.(session.workspaceId) : null;
    const thread = await this.service.publishThread(pondId, {
      sessionId,
      title: options.title || session.title || "Untitled",
      agent: session.agent,
      model: session.model,
      mode: options.mode ?? "shared",
      private: options.private === true,
      permissionMode: session.permissionMode,
      state: stateOf(session.status),
      ...this.duckFields(sessionId),
      ...(workspace?.name ? { workspace: workspace.name } : {}),
      ...(workspace?.branch ? { branch: workspace.branch } : {}),
      ...(options.requester ? { requester: options.requester } : {}),
    });
    this.track(pondId, thread.id);
    if (!thread.private) await this.backfill(pondId, thread.id);
    return thread;
  }

  // "On my devices": the Owner's Pond has nobody else in it, so the project's chats are shared into it as visible threads.

  /** Device shares and new-chat shares go one after another: the relay limits how many calls run together. */
  private deviceChain: Promise<void> = Promise.resolve();

  private inDevicesQueue<T>(run: () => Promise<T>): Promise<T> {
    const next = this.deviceChain.then(run, run);
    this.deviceChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /**
   * The Pond just went onto the Owner's devices: every thread it recorded is written again (its cloud documents went when it
   * was last taken off them), then each open chat of the project that has no thread is shared. A Private thread stays private.
   * Newest first, at most DEVICE_CHATS_MAX; a chat that fails is counted, never thrown.
   */
  shareChatsToDevices(pondId: string): Promise<{ shared: number; failed: number }> {
    return this.inDevicesQueue(async () => {
      const out = { shared: 0, failed: 0 };
      const projectId = this.service.projectIdOf(pondId);
      const kept = Object.entries(this.service.ownThreadsOf(pondId)).filter(
        ([, t]) => !t.private && !t.requester && this.host.getSession(t.sessionId),
      );
      let budget = DEVICE_CHATS_MAX;
      for (const [threadId, local] of kept) {
        if (budget-- <= 0) break;
        const session = this.host.getSession(local.sessionId)!;
        if (session.archivedAt) continue;
        try {
          this.track(pondId, threadId);
          await this.service.updateThread(pondId, threadId, {
            state: stateOf(session.status),
            permissionMode: session.permissionMode,
            ...this.duckFields(session.id),
          });
          await this.backfill(pondId, threadId);
          out.shared++;
        } catch {
          out.failed++;
        }
      }
      const open = projectId ? (this.host.openChats?.(projectId) ?? []) : [];
      for (const sessionId of open) {
        if (budget <= 0) break;
        if (this.service.threadOfSession(pondId, sessionId)) continue;
        budget--;
        try {
          await this.share(pondId, sessionId);
          out.shared++;
        } catch {
          out.failed++;
        }
      }
      return out;
    });
  }

  /** A chat started on this Mac: shared into its project's Pond when that Pond is on the Owner's devices. */
  private onChatStarted(sessionId: string): void {
    const projectId = this.host.projectOf?.(sessionId);
    if (!projectId || !this.autoSharePondOf(projectId)) return;
    const delay = this.options.autoShareDelayMs ?? 1500;
    void this.inDevicesQueue(async () => {
      // The start route shares the chats it makes itself, and the Pond may have changed since: look again, then share once.
      if (delay > 0) await new Promise((r) => setTimeout(r, delay));
      const pondId = this.autoSharePondOf(projectId);
      if (!pondId || this.service.threadOfSession(pondId, sessionId)) return;
      const session = this.host.getSession(sessionId);
      if (!session || session.archivedAt) return;
      // Private is never written: a chat that is Private in any Pond of its project stays on this Mac.
      if (this.service.isPrivateDuck(projectId, sessionId)) return;
      await this.share(pondId, sessionId);
    }).catch(() => undefined);
  }

  /**
   * The Pond a new chat of this project is shared into by default: the Owner's devices Pond, or (Room Ducks for Members to
   * read, read-only) the Owner's Pond with people in it.
   */
  private autoSharePondOf(projectId: string): string | null {
    return this.service.devicesPondOf(projectId) ?? this.service.peoplePondOf(projectId);
  }

  /**
   * Once, when the bridge starts: the open Ducks of every shared Pond this Mac owns that have no thread yet are shared, so a
   * Member can read what the Owner's Ducks already said (the 30-day window). Idempotent: a chat with a thread, private or
   * not, is left alone; a chat that is Private in its project is never written; a chat that started before the Pond's first
   * invite (or in a Pond whose first invite time was never recorded) is never shared.
   */
  backfillPeoplePonds(): Promise<{ shared: number; failed: number }> {
    return this.inDevicesQueue(async () => {
      const out = { shared: 0, failed: 0 };
      for (const pondId of this.service.peoplePondIds()) {
        const projectId = this.service.projectIdOf(pondId);
        if (!projectId) continue;
        // Threads shared before they carried the Duck's id get it now, so a Member's card finds them.
        for (const [threadId, local] of Object.entries(this.service.ownThreadsOf(pondId))) {
          if (local.private || local.duckId || !this.host.getSession(local.sessionId)) continue;
          const fields = this.duckFields(local.sessionId);
          if (!fields.duckId) continue;
          this.track(pondId, threadId);
          await this.service
            .updateThread(pondId, threadId, { state: local.state ?? "idle", ...fields })
            .catch(() => undefined);
        }
        // The Pond's rule (docs/ponds.md): Ducks from before its first invite stay Private. A chat is shared here only when it
        // started after that invite; with no recorded invite time nothing can be proven new, so nothing is shared.
        const invitedAt = this.service.firstInviteAt(pondId);
        if (invitedAt === null) continue;
        for (const sessionId of this.host.openChats?.(projectId) ?? []) {
          if (this.service.threadOfSession(pondId, sessionId) || this.service.isPrivateDuck(projectId, sessionId))
            continue;
          const started = Date.parse(this.host.getSession(sessionId)?.createdAt ?? "");
          if (!(started > invitedAt)) continue;
          try {
            await this.share(pondId, sessionId);
            out.shared++;
          } catch {
            out.failed++;
          }
        }
      }
      return out;
    });
  }

  /** The newest rows of the chat, as events, so a member who opens the thread sees where it is. */
  private async backfill(pondId: string, threadId: string): Promise<void> {
    const local = this.service.localThread(pondId, threadId);
    const t = this.find(pondId, threadId);
    if (!local || !t || local.private) return;
    // Only the last 30 days of the Duck's words go to the cloud.
    const since = this.now() - DUCK_HISTORY_MS;
    const rows = this.host
      .messagesAfter(local.sessionId, 0, 2000)
      .filter((row) => (Date.parse(row.createdAt) || this.now()) >= since)
      .slice(-KEEP_EVENTS);
    const normalizer = new Normalizer();
    t.normalizer = normalizer;
    for (const row of rows) {
      for (const body of normalizer.message(row.role, row.kind, row.payload))
        this.queue(t, this.attribute(local.sessionId, body), Date.parse(row.createdAt) || this.now());
    }
    for (const ev of this.host.timelineTail?.(local.sessionId) ?? []) this.queueTimeline(t, ev);
    for (const request of this.host.openRequests(local.sessionId))
      this.queue(t, normalizer.request(request.id, request.kind, request.payload));
    const session = this.host.getSession(local.sessionId);
    if (session) {
      t.state = stateOf(session.status);
      this.queue(t, { type: "state", state: t.state });
    }
    await this.flush();
  }

  private find(pondId: string, threadId: string): Tracked | undefined {
    const local = this.service.localThread(pondId, threadId);
    return local ? this.tracked.get(local.sessionId)?.find((t) => t.threadId === threadId) : undefined;
  }

  private async syncThread(pondId: string, threadId: string): Promise<void> {
    const t = this.find(pondId, threadId);
    const session = t && this.host.getSession(this.service.localThread(pondId, threadId)!.sessionId);
    await this.service.updateThread(pondId, threadId, {
      state: t?.state ?? "idle",
      ...(session ? { permissionMode: session.permissionMode } : {}),
      ...this.duckFields(session?.id),
    });
  }

  /** The Duck's name and Open flag for the thread document (08.4b); nothing when the host cannot say. */
  private duckFields(sessionId: string | undefined): { duckName?: string; duckId?: string; open?: boolean } {
    const d = sessionId ? this.host.duck?.(sessionId) : undefined;
    if (!d) return {};
    const name = d.name?.trim();
    return { ...(name ? { duckName: name } : {}), ...(d.id ? { duckId: d.id } : {}), open: d.open };
  }

  // out: host to pond

  private buffer = new Map<Tracked, Array<{ body: ThreadEventBody; at: number }>>();

  private queue(t: Tracked, body: ThreadEventBody, at = this.now()): void {
    const list = this.buffer.get(t) ?? [];
    list.push({ body, at });
    this.buffer.set(t, list);
    if (!this.timer) {
      this.timer = setTimeout(() => {
        this.timer = null;
        void this.flush().catch(() => undefined);
      }, this.flushMs);
      this.timer.unref?.();
    }
  }

  /**
   * A host timeline event as a member's Mac gets it: the host's order and ids untouched, its author named (the
   * owner's own prompts say who the owner is, since "you" means someone else over there), and nothing private to
   * the sending composer (its nonce).
   */
  private queueTimeline(t: Tracked, ev: TimelineEvent): void {
    const me = this.service.me;
    const out = { ...ev } as Record<string, unknown>;
    delete out.clientNonce;
    // A reader refuses text past the cap, which would lose the whole event: an overlong message is cut instead.
    if (typeof out.text === "string" && out.text.length > MAX_TEXT) out.text = out.text.slice(0, MAX_TEXT - 1) + "…";
    if (out.detail !== undefined && JSON.stringify(out.detail).length > MAX_TEXT) delete out.detail;
    if ((ev.type === "turn.started" || ev.type === "prompt.queued") && !ev.author) {
      out.author = { id: me.id, name: me.name, initial: [...(me.name.trim() || "?")][0]!.toUpperCase() };
    }
    this.queue(t, { type: "timeline", ev: out as unknown as TimelineEvent }, Date.parse(ev.at) || this.now());
  }

  /** Who a user row's text came from: a member's message waiting in `sent` (taken once), else the starter. */
  private sender(sessionId: string, text: string): { by: string; byName: string } {
    const waiting = this.sent.get(sessionId);
    const index = waiting?.findIndex((s) => s.text === text) ?? -1;
    if (waiting && index >= 0) {
      const [who] = waiting.splice(index, 1);
      return { by: who!.by, byName: who!.byName };
    }
    const me = this.service.me;
    return { by: me.id, byName: me.name };
  }

  private attribute(sessionId: string, body: ThreadEventBody, who?: { by: string; byName: string }): ThreadEventBody {
    if (body.type !== "user") return body;
    const s = who ?? this.sender(sessionId, body.text);
    return { ...body, by: s.by, byName: s.byName, author: { id: s.by, name: s.byName, kind: "person" } };
  }

  /** Records who took part, for shared and private threads alike (a private thread's events never leave). */
  private noteWho(t: Tracked, who: { by: string; byName: string }, at: number): void {
    void this.service
      .noteParticipant(t.pondId, t.threadId, { id: who.by, name: who.byName }, at, t.state)
      .catch(() => undefined);
  }

  private onHostEvent(e: HostEvent): void {
    const list = this.tracked.get(e.sessionId);
    if (!list) return;
    if (e.type === "archived") {
      if (e.archived) void this.unshareArchived(e.sessionId).catch(() => undefined);
      return;
    }
    // A user row is attributed once, however many ponds the chat is in.
    const text =
      e.type === "message" &&
      e.role === "user" &&
      e.kind === "user/text" &&
      typeof (e.payload as { text?: unknown })?.text === "string"
        ? (e.payload as { text: string }).text
        : null;
    const who = text !== null ? this.sender(e.sessionId, text) : undefined;
    for (const t of list) {
      const local = this.service.localThread(t.pondId, t.threadId);
      if (!local) continue;
      if (e.type === "timeline") {
        // Stored events only: the ephemeral reply.delta never leaves this Mac.
        if (!local.private && "seq" in e.event) this.queueTimeline(t, e.event);
        continue;
      }
      if (who && e.type === "message") this.noteWho(t, who, Date.parse(e.createdAt) || this.now());
      if (e.type === "title") {
        // A rename republishes the thread document under the new name (a private thread only keeps it locally).
        void this.service
          .updateThread(t.pondId, t.threadId, { state: t.state, title: e.title, ...this.duckFields(local.sessionId) })
          .catch(() => undefined);
        continue;
      }
      if (local.private) continue;
      if (e.type === "message") {
        for (const body of t.normalizer.message(e.role, e.kind, e.payload)) {
          this.queue(t, this.attribute(e.sessionId, body, who), Date.parse(e.createdAt) || this.now());
        }
      } else if (e.type === "mode") {
        // Whether members may message this chat follows its permission mode.
        void this.service
          .updateThread(t.pondId, t.threadId, { state: t.state, permissionMode: e.permissionMode })
          .catch(() => undefined);
      } else if (e.type === "request") {
        t.waitingFor = e.request.kind === "question" ? "question" : "approval";
        t.needsYou = e.request.kind === "question" ? "question" : e.request.kind === "plan" ? "plan" : "approval";
        const body = t.normalizer.request(e.request.id, e.request.kind, e.request.payload);
        if (body.type === "question") t.urgency = body.urgency ?? ASK_DEFAULT_URGENCY;
        this.queue(t, body);
      } else if (e.type === "request-resolved") {
        delete t.waitingFor;
        delete t.needsYou;
        delete t.urgency;
        this.queue(t, { type: "resolved", requestId: e.requestId });
        void this.service.releaseHold(t.pondId, e.requestId).catch(() => undefined);
      } else if (e.type === "status") {
        const state = stateOf(e.status);
        // A new turn ends the Room's ask for the person (the Room drops it the same moment).
        if (state === "working" && t.typed) {
          delete t.typed;
          if (!t.waitingFor) delete t.urgency;
        }
        if (state !== t.state) {
          t.state = state;
          this.queue(t, { type: "state", state });
          if (state === "idle") {
            this.host.setGuestTurn(e.sessionId, false);
            void this.reportChanges(t).catch(() => undefined);
          }
        }
      }
    }
  }

  /** An archived chat stops being shared: its thread leaves every pond it was in, with a Ripple unless it was private. */
  private async unshareArchived(sessionId: string): Promise<void> {
    await this.flush().catch(() => undefined);
    for (const t of this.tracked.get(sessionId) ?? []) {
      const local = this.service.localThread(t.pondId, t.threadId);
      if (!local || local.private) continue;
      const title = local.title || "Untitled";
      await this.service.setThreadPrivate(t.pondId, t.threadId, true, t.state).catch(() => undefined);
      await this.service.ripple(t.pondId, `archived ${title}`, undefined, "archived").catch(() => undefined);
    }
  }

  private async reportChanges(t: Tracked): Promise<void> {
    const local = this.service.localThread(t.pondId, t.threadId);
    const changes = local && this.host.changes ? await this.host.changes(local.sessionId) : null;
    if (changes) {
      this.queue(t, {
        type: "changed",
        files: changes.files,
        added: changes.added,
        removed: changes.removed,
        paths: changes.paths.slice(0, MAX_PATHS),
      });
    }
  }

  /**
   * The thread document's state and why the person is needed. A question the Room holds for the person with no host
   * request behind it (`typed`) reads as waiting, the same as the Room's own thread does.
   */
  private statusPatch(
    t: Tracked,
    state: ThreadState,
  ): {
    state: ThreadState;
    waitingFor: "approval" | "question" | null;
    needsYou: ThreadNeedsYou | null;
    urgency: AskUrgency | null;
  } {
    if (state !== "waiting" && !t.typed) return { state, waitingFor: null, needsYou: null, urgency: null };
    const fallback = t.typed ? "question" : "approval";
    return {
      state: "waiting",
      waitingFor: t.waitingFor ?? fallback,
      needsYou: t.needsYou ?? t.waitingFor ?? fallback,
      urgency: t.urgency ?? null,
    };
  }

  /**
   * The Room's ask for a chat changed (13.7c): `ask` is how soon the person is needed, null when nothing asks. The Duck
   * document is rewritten in the one write order of the bridge, carrying the urgency in its `status`.
   */
  noteAsk(sessionId: string, ask: RoomAskNote | null): void {
    for (const t of this.tracked.get(sessionId) ?? []) {
      const local = this.service.localThread(t.pondId, t.threadId);
      if (!local || local.private) continue;
      if (ask) {
        if (t.typed && t.urgency === ask.urgency) continue;
        if (t.waitingFor === "approval" || t.needsYou === "plan") continue;
        t.typed = true;
        t.urgency = ask.urgency;
      } else {
        if (!t.typed) continue;
        delete t.typed;
        if (!t.waitingFor) delete t.urgency;
      }
      this.chain = this.chain.then(
        () =>
          this.service
            .updateThread(t.pondId, t.threadId, {
              ...this.statusPatch(t, t.state),
              ...this.duckFields(this.service.localThread(t.pondId, t.threadId)?.sessionId),
            })
            .catch(() => undefined),
        () => undefined,
      );
    }
  }

  /**
   * A chat's Duck may have changed: each shared thread of it whose document differs from the Duck's name or Open flag now
   * is rewritten in the bridge's write order. The thread's local record holds what was last published, so an event that
   * changes nothing writes nothing, and the write itself emits nothing here.
   */
  noteDuck(sessionId: string): void {
    for (const t of this.tracked.get(sessionId) ?? []) {
      const local = this.service.localThread(t.pondId, t.threadId);
      if (!local || local.private) continue;
      const now = this.duckFields(sessionId);
      if (now.open === undefined) continue;
      if (
        now.open === local.open &&
        (now.duckName === undefined || now.duckName === local.duckName) &&
        (now.duckId === undefined || now.duckId === local.duckId)
      )
        continue;
      this.chain = this.chain.then(
        () =>
          this.service
            .updateThread(t.pondId, t.threadId, { ...this.statusPatch(t, t.state), ...this.duckFields(sessionId) })
            .catch(() => undefined),
        () => undefined,
      );
    }
  }

  /** Writes what is buffered: one batch per thread, in order. Serialized so batches never overtake each other. */
  flush(): Promise<void> {
    const run = async (): Promise<void> => {
      if (this.timer) {
        clearTimeout(this.timer);
        this.timer = null;
      }
      const batches = [...this.buffer];
      this.buffer = new Map();
      for (const [t, items] of batches) {
        const local = this.service.localThread(t.pondId, t.threadId);
        if (!local || local.private || items.length === 0) continue;
        const first = this.service.allocSeq(t.pondId, t.threadId, items.length);
        const events = items.map((item, i) => ({ ...item.body, seq: first + i, at: item.at }) as ThreadEvent);
        await this.service.publishEvents(t.pondId, t.threadId, events);
        const last = [...items].reverse().find((i) => i.body.type === "state");
        if (last && last.body.type === "state") {
          await this.service.updateThread(t.pondId, t.threadId, {
            ...this.statusPatch(t, last.body.state),
            ...this.duckFields(this.service.localThread(t.pondId, t.threadId)?.sessionId),
          });
        }
      }
    };
    this.chain = this.chain.then(run, run);
    return this.chain;
  }

  // in: members' commands, on the starter's Mac

  async runCommands(pondId: string): Promise<CommandOutcome[]> {
    // The Members' queued asks (a Duck, leaving) wait in the cloud for this Mac and are applied first, in the cloud's order.
    await this.service.applyQueuedActsOf(pondId).catch(() => undefined);
    return this.service
      .processCommands(pondId, (v) => this.execute(pondId, v))
      .then(async (outcomes) => {
        for (const o of outcomes) {
          // Only a refusal a person can act on is said to the pond, in plain words; the rest (a bad signature, an old
          // key, a reused nonce) are not for the flock to read.
          const line = o.ok ? null : plainRefusal(o.reason);
          if (line) await this.service.ripple(pondId, line).catch(() => undefined);
        }
        return outcomes;
      });
  }

  /** Where a verified command meets the host. `answer` is only for a question; there is no approve or stop. */
  private async execute(pondId: string, v: VerifiedCommand): Promise<void> {
    const { cmd, from } = v;
    // A Member's Duck spends the Owner's tokens: it is recorded as waiting and runs only when the Owner approves it.
    if (cmd.kind === "start") {
      // The Owner's own device asks: it runs now. Only a Member's waits for the Owner's approval.
      if (from.role === "owner") {
        await this.startOwn(pondId, from, cmd);
        return;
      }
      await this.service.receiveStart(pondId, from, cmd);
      return;
    }
    if (cmd.kind === "artifacts" || cmd.kind === "artifact") return this.artifactsFor(pondId, v);
    const thread = v.thread;
    if (!thread) throw new FlotillaError("no such thread");
    const session = this.host.getSession(thread.sessionId);
    if (!session) throw new FlotillaError("that thread's chat is gone");
    if (cmd.kind === "message" || cmd.kind === "steer") {
      if (!cmd.text?.trim()) throw new FlotillaError("empty message");
      if (session.permissionMode === "bypassPermissions") {
        throw new FlotillaError("this thread runs without asking, so only its starter can message it");
      }
      await this.deliver(thread.sessionId, from.id, from.name, cmd.text, cmd.kind === "steer" ? "steer" : "queue");
      return;
    }
    if (cmd.kind === "withdraw" || cmd.kind === "edit-queued" || cmd.kind === "steer-queued") {
      await this.changeQueued(thread.sessionId, from, cmd);
      return;
    }
    if (cmd.kind === "answer") {
      if (!cmd.requestId || cmd.answer === undefined) throw new FlotillaError("an answer needs its question");
      const request = this.host.openRequests(thread.sessionId).find((r) => r.id === cmd.requestId);
      if (!request) throw new FlotillaError("that question is already answered");
      if (request.kind !== "question") throw new FlotillaError("only the starter approves an action");
      const hold = await this.service.heldBy(pondId, cmd.requestId);
      if (hold && hold.by !== from.id) throw new FlotillaError(`${hold.byName} is answering`);
      this.host.setGuestTurn(thread.sessionId, true);
      this.host.respond(cmd.requestId, {
        decision: "allow",
        answers: Normalizer.answersFor(request.payload, cmd.answer),
        approver: { kind: "person", id: from.id, name: from.name },
      });
      await this.service.ripple(pondId, "answered a question", { id: from.id, name: from.name }).catch(() => undefined);
      return;
    }
    if (cmd.kind === "diff") {
      await this.answerDiff(pondId, cmd.threadId, thread.sessionId, cmd.id, from.id, cmd.path);
      return;
    }
    if (cmd.kind === "stop") {
      // Verified as the Owner's already (service.verifyCommand): any non-private Duck, never a Member's say-so.
      if (!this.host.stop) throw new FlotillaError("this Mac cannot stop a duck");
      await this.host.stop(thread.sessionId, from.name);
    }
  }

  /**
   * `withdraw`, `edit-queued`, `steer-queued` (21.12b): a Member acts only on the queued messages they sent, the Owner on
   * any. The host checks the sender again; an unknown id is refused here in the same words.
   */
  private async changeQueued(
    sessionId: string,
    from: { id: string; name: string; role?: string },
    cmd: CommandDoc,
  ): Promise<void> {
    const { host } = this;
    if (!host.queue || !host.removeQueued || !host.editQueued || !host.steerQueued || !cmd.queuedId)
      throw new FlotillaError("this Mac cannot change a queued message");
    const row = host.queue(sessionId).find((q) => q.id === cmd.queuedId);
    if (!row) throw new FlotillaError(QUEUED_GONE);
    const actor: Actor = {
      kind: "human",
      memberId: from.id,
      role: from.role === "owner" || from.role === "viewer" ? from.role : "member",
    };
    const ctx = { thread: { starter: "", private: false }, mine: row.author?.id === from.id };
    const verdict = decide(actor, "change-queued", ctx);
    if (!verdict.ok) throw new FlotillaError(verdict.reason);
    // The Owner's own say-so (any message) rather than a sender's: what the host records as who changed it.
    const owner = decide(actor, "change-queued", { ...ctx, mine: false }).ok;
    const by: QueuedBy = { id: from.id, name: from.name, kind: owner ? "owner" : "person" };
    try {
      if (cmd.kind === "withdraw") host.removeQueued(sessionId, cmd.queuedId, by);
      else if (cmd.kind === "edit-queued") host.editQueued(sessionId, cmd.queuedId, { text: cmd.text ?? "" }, by);
      else await host.steerQueued(sessionId, cmd.queuedId, by);
    } catch (error) {
      // The host's own sentence (already steering, no such message, not yours) is the refusal.
      throw error instanceof FlotillaError
        ? error
        : new FlotillaError(error instanceof Error ? error.message : QUEUED_GONE);
    }
  }

  /** The Owner's own `start` command (from their browser): a verified Owner, so it starts at once, no approval. */
  private async startOwn(pondId: string, from: { id: string; name: string }, cmd: CommandDoc): Promise<void> {
    const agent = cmd.agent === "codex" ? "codex" : cmd.agent === "claude" ? "claude" : null;
    if (!cmd.text?.trim() || !agent || !cmd.model) throw new FlotillaError("choose Claude or Codex and a model");
    // A repeat of this start (the same key) starts nothing: the first Duck stands.
    await this.service.dedupe(pondId, from.id, cmd.key, () =>
      this.startFor(
        pondId,
        {
          requestId: cmd.requestId ?? cmd.id,
          memberId: from.id,
          name: from.name,
          text: cmd.text!,
          agent,
          model: cmd.model!,
          ...(cmd.title ? { title: cmd.title } : {}),
          at: this.now(),
        },
        true,
      ),
    );
  }

  /**
   * What changed in a thread's workspace, and one file's patch when asked: written beside the thread's events for the
   * member who asked (and anyone else in the pond: the thread is not private), size-capped, deleted after ten minutes.
   * A path that is not among the changed files is refused, so a request cannot name any other file on this Mac.
   */
  private async answerDiff(
    pondId: string,
    threadId: string,
    sessionId: string,
    requestId: string,
    to: string,
    path: string | undefined,
  ): Promise<DiffResult> {
    const changes = this.host.changes ? await this.host.changes(sessionId) : null;
    if (!changes) throw new FlotillaError("no diff to show");
    const files = changes.paths.slice(0, MAX_PATHS).map((p) => {
      const stat = changes.fileStats?.find((s) => s.path === p);
      return { path: p, ...(stat ? { changes: stat.changes } : {}) };
    });
    let patch: DiffResult["patch"];
    if (path) {
      if (!changes.paths.includes(path) || path.startsWith("/") || path.split("/").includes("..")) {
        throw new FlotillaError("that file is not in the changes");
      }
      const text = this.host.diff ? await this.host.diff(sessionId, path) : null;
      if (text === null) throw new FlotillaError("no diff to show");
      const bytes = Buffer.from(text, "utf8");
      const truncated = bytes.length > MAX_DIFF_RESULT_BYTES;
      patch = {
        path,
        text: truncated
          ? bytes
              .subarray(0, MAX_DIFF_RESULT_BYTES)
              .toString("utf8")
              .replace(/\uFFFD+$/, "")
          : text,
        truncated,
      };
    }
    return this.service.publishDiffResult(pondId, threadId, {
      id: requestId,
      to,
      files,
      summary: { files: changes.files, added: changes.added, removed: changes.removed },
      ...(patch ? { patch } : {}),
    });
  }

  /**
   * `artifacts`: the list. `artifact`: one file, only when its id is in the list this Mac would give right now (so a
   * path cannot name anything else), under the size cap, sent in chunks. Refusals are short fixed sentences.
   */
  private async artifactsFor(pondId: string, v: VerifiedCommand): Promise<void> {
    const { cmd, from } = v;
    const projectId = this.service.projectIdOf(pondId);
    const rows =
      projectId && this.options.artifacts
        ? this.options.artifacts(projectId, this.service.privateSessionIds(pondId)).slice(0, MAX_ARTIFACT_ITEMS)
        : [];
    const items: SharedArtifact[] = rows.map((r) => ({
      path: r.id,
      name: r.name,
      kind: r.kind,
      source: r.source,
      modifiedAt: r.modifiedAt,
      size: r.size,
      ...(r.duckName ? { duckName: r.duckName } : {}),
      ...(r.branch ? { branch: r.branch } : {}),
    }));
    if (cmd.kind === "artifacts") {
      await this.service.publishArtifactsResult(pondId, { id: cmd.id, to: from.id, items });
      return;
    }
    const row = cmd.path && ARTIFACT_ID.test(cmd.path) ? rows.find((r) => r.id === cmd.path) : undefined;
    const refuse = async (line: string): Promise<void> => {
      await this.service.publishArtifactsRefusal(pondId, cmd.id, from.id, line);
    };
    if (!row) return refuse("That file is no longer shared.");
    let bytes: Buffer;
    let name = row.name;
    try {
      const st = fs.statSync(row.absPath);
      if (st.isDirectory() && isCanvasDir(row.absPath)) {
        // A canvas folder travels as one bundle file the member's Mac unpacks and draws (view only).
        bytes = packCanvasBundle(row.absPath, MAX_ARTIFACT_BYTES);
        name = `${row.name}bundle`;
      } else {
        if (!st.isFile()) return refuse("That file is no longer shared.");
        if (st.size > MAX_ARTIFACT_BYTES) return refuse("That file is too large to send (25 MB at most).");
        bytes = fs.readFileSync(row.absPath);
      }
    } catch (err) {
      if (err instanceof CanvasError) return refuse(err.message);
      return refuse("That file is no longer shared.");
    }
    if (bytes.length > MAX_ARTIFACT_BYTES) return refuse("That file is too large to send (25 MB at most).");
    await this.service.publishArtifactsResult(pondId, {
      id: cmd.id,
      to: from.id,
      items: [],
      file: { path: row.id, name, kind: row.kind, bytes },
    });
  }

  /** Your own thread's changes, asked of this Mac directly (no command): the same answer a member would get. */
  async localDiff(pondId: string, threadId: string, path?: string): Promise<DiffResult> {
    const local = this.service.localThread(pondId, threadId);
    if (!local) throw new FlotillaError("no such thread", 404);
    const changes = this.host.changes ? await this.host.changes(local.sessionId) : null;
    if (!changes) throw new FlotillaError("no diff to show");
    const files = changes.paths.slice(0, MAX_PATHS).map((p) => ({ path: p }));
    let patch: DiffResult["patch"];
    if (path) {
      const text = this.host.diff ? await this.host.diff(local.sessionId, path) : null;
      if (text === null) throw new FlotillaError("no diff to show");
      patch = { path, text: text.slice(0, MAX_DIFF_RESULT_BYTES), truncated: text.length > MAX_DIFF_RESULT_BYTES };
    }
    const at = this.now();
    return {
      id: "local",
      threadId,
      to: this.service.me.id,
      at,
      expiresAt: at + 600_000,
      files,
      summary: { files: changes.files, added: changes.added, removed: changes.removed },
      ...(patch ? { patch } : {}),
    };
  }

  /**
   * The Owner approves a Member's waiting Duck: it starts through the normal path and gets the Member's first message.
   * If it cannot start (this Mac does not hold the folder) the request stays waiting, so nothing the Member asked is lost.
   */
  async approveStart(pondId: string, requestId: string): Promise<void> {
    const found = await this.service.takeStart(pondId, requestId);
    try {
      if (!found.agent || !found.model) throw new FlotillaError("That request is not a Duck to start.", 409);
      await this.startFor(pondId, { ...found, agent: found.agent, model: found.model });
    } catch (error) {
      await this.service.restoreStart(pondId, found).catch(() => undefined);
      throw error;
    }
  }

  /** The Owner declines: the request is dropped and the Room says so in one line. */
  declineStart(pondId: string, requestId: string, reason?: string): Promise<void> {
    return this.service.declineStart(pondId, requestId, reason);
  }

  /** An allowed request to message a Duck: the Member's words reach it as they would from a command, attributed to them. */
  private async deliverAllowed(
    pondId: string,
    request: { memberId: string; name: string; text: string; threadId?: string | undefined },
  ): Promise<void> {
    const thread = request.threadId ? this.service.localThread(pondId, request.threadId) : null;
    // A Duck made Private since is gone to everyone but its starter.
    if (!thread || thread.private) throw new FlotillaError("That Duck is gone.", 404);
    const session = this.host.getSession(thread.sessionId);
    if (!session) throw new FlotillaError("that thread's chat is gone");
    if (session.permissionMode === "bypassPermissions")
      throw new FlotillaError("this thread runs without asking, so only its starter can message it");
    await this.deliver(thread.sessionId, request.memberId, request.name, request.text, "queue");
  }

  /**
   * A Member's Duck on the pond owner's Mac (once the Owner approves): a chat in the pond's folder, in the owner's
   * default permission mode and never `bypassPermissions` (it would run a stranger's words without asking), with the
   * member as its requester and first participant. Published like any thread, so everyone sees it; the member's Mac
   * opens it by `requestId`.
   */
  private async startFor(
    pondId: string,
    request: Pick<StartRequest, "requestId" | "memberId" | "name" | "text" | "title" | "at" | "agent" | "model">,
    own = false,
  ): Promise<string> {
    const from = { id: request.memberId, name: request.name };
    const cmd = { text: request.text, model: request.model, title: request.title, requestId: request.requestId };
    const text = cmd.text.trim();
    if (!text || text.length > MAX_TEXT) throw new FlotillaError("empty message");
    const agent = request.agent;
    if (!/^[A-Za-z0-9._:[\]/-]{1,100}$/.test(cmd.model)) {
      throw new FlotillaError("choose Claude or Codex and a model");
    }
    const projectId = this.service.projectIdOf(pondId);
    if (!projectId || !this.options.startChat) throw new FlotillaError(NO_PROJECT_HERE, 409);
    const wanted = this.options.permissionModeFor?.(pondId);
    const permissionMode = !wanted || wanted === "bypassPermissions" ? "default" : wanted;
    const started = await this.options.startChat(projectId, {
      text,
      agent,
      model: cmd.model,
      permissionMode,
      main: true,
    });
    if (!started) throw new FlotillaError(NO_PROJECT_HERE, 409);
    // The first message is theirs: match it to the host's user row, and say who sent it in the owner's transcript. The
    // Owner's own Duck is just theirs: no note, and not a guest's turn (the chat's own rules apply).
    if (!own) {
      const waiting = this.sent.get(started.sessionId) ?? [];
      waiting.push({ text, by: from.id, byName: from.name });
      this.sent.set(started.sessionId, waiting.slice(-20));
      this.host.note(started.sessionId, `${from.name} started this thread.`, from.id);
      this.host.setGuestTurn(started.sessionId, true);
    }
    const thread = await this.share(pondId, started.sessionId, {
      mode: "shared",
      ...(cmd.title ? { title: cmd.title } : {}),
      requester: { memberId: from.id, requestId: cmd.requestId, name: from.name },
    });
    if (own) return thread.id;
    await this.service
      .noteParticipant(pondId, thread.id, { id: from.id, name: from.name }, this.now(), "working")
      .catch(() => undefined);
    return thread.id;
  }

  private async deliver(
    sessionId: string,
    by: string,
    byName: string,
    text: string,
    mode: "queue" | "steer",
  ): Promise<void> {
    const list = this.sent.get(sessionId) ?? [];
    list.push({ text, by, byName });
    this.sent.set(sessionId, list.slice(-20));
    this.host.note(sessionId, `${byName} sent the next message.`, by);
    this.host.setGuestTurn(sessionId, true);
    await this.host.send(sessionId, text, {
      mode,
      origin: { kind: "outside", by: { id: by, name: byName } },
      author: { id: by, name: byName },
    });
  }

  // what the host routes call

  /** A message to a thread: the starter's own goes straight to the host, a member's goes out as a signed command. */
  async message(
    pondId: string,
    threadId: string,
    text: string,
    mode: "queue" | "steer" = "queue",
  ): Promise<SendResult> {
    const local = this.service.localThread(pondId, threadId);
    if (local) {
      const me = this.service.me;
      this.host.note(local.sessionId, `${me.name} sent the next message.`, me.id);
      const queued = (
        await this.host.send(local.sessionId, text, {
          mode,
          origin: { kind: "outside", by: { id: me.id, name: me.name } },
        })
      ).queued;
      return queued
        ? { ok: true, queued: true, state: "queued", line: "Queued. It runs after what it's doing now." }
        : { ok: true, queued: false, state: "sent", line: "Sent." };
    }
    try {
      const sent = await this.service.sendCommandTo(pondId, threadId, {
        kind: mode === "steer" ? "steer" : "message",
        text,
      });
      // Waiting for the starter's Mac to take it.
      return {
        ok: true,
        queued: true,
        state: "queued",
        line: `Waiting for ${sent.starterName}'s Mac to pick it up.`,
      };
    } catch (error) {
      // A role or a mode that does not allow it is an answer, not a failure: the reason, in a sentence.
      if (error instanceof FlotillaError && error.status === 403 && error.message) {
        return { ok: false, queued: false, state: "refused", line: error.message };
      }
      throw error;
    }
  }

  async hold(pondId: string, requestId: string): Promise<{ ok: boolean; heldBy: string }> {
    return this.service.hold(pondId, requestId);
  }

  /** Answers a question: holds it first (a second answerer gets a 409 naming who), then asks. */
  async answer(pondId: string, threadId: string, requestId: string, answer: string): Promise<{ ok: true }> {
    const held = await this.service.hold(pondId, requestId);
    if (!held.ok) throw new FlotillaError(`${held.heldBy} is answering`, 409, { heldBy: held.heldBy });
    const local = this.service.localThread(pondId, threadId);
    if (local) {
      const request = this.host.openRequests(local.sessionId).find((r) => r.id === requestId);
      if (!request) throw new FlotillaError("that question is already answered", 409);
      if (request.kind !== "question") throw new FlotillaError("not a question", 400);
      this.host.respond(requestId, { decision: "allow", answers: Normalizer.answersFor(request.payload, answer) });
      return { ok: true };
    }
    const { events } = await this.service.readEvents(pondId, threadId, 0);
    if (events.some((e) => e.type === "resolved" && e.requestId === requestId)) {
      throw new FlotillaError("that question is already answered", 409);
    }
    await this.service.sendCommand(pondId, threadId, { kind: "answer", requestId, answer });
    return { ok: true };
  }
}
