import path from "node:path";

import { createFlotilla, type Flotilla } from "../flotilla/index.js";
import type { CloudLocation } from "../cloud/location.js";
import { defaultHookInstallPaths } from "../fleet/hook-install.js";
import { logger } from "../utils/logger.js";
import { readAddonMcpServers } from "./addon-mcp.js";
import { AgentSettings } from "./agent-settings.js";
import { AgentTools } from "./agent-tools.js";
import { Artifacts } from "./artifacts.js";
import { defaultTitleCall, type TitleModelCall } from "./auto-title.js";
import { ChatStarter } from "./chat-starter.js";
import type { ChatFocus } from "./focus.js";
import { haikuDecider } from "./decider.js";
import type { DiskCleanup } from "./disk-cleanup.js";
import { GitActions, type GitActionsOptions } from "./git-actions.js";
import type { GitHubAdapter } from "./git-pond.js";
import { HandoverNote } from "./handover-note.js";
import { SQUEAK_AUTO, SessionHost, logHostError, type HostOptions } from "./host.js";
import type { TurnOrigin } from "../shared/timeline-event.js";
import { MemoryLessons } from "./memory-lessons.js";
import { NotificationChoicesStore, noticeWanted } from "./notification-choices.js";
import {
  createDecider,
  createFinishWriters,
  createSummaryWriters,
  deciderHelperDirs,
  onDeviceTitleCall,
  resolveDeciderHelper,
} from "./on-device.js";
import { ducksOwnBranch, Placement, PlacementError } from "./placement.js";
import { PondBoard } from "./pond-board.js";
import { PondFiles } from "./pond-files.js";
import { PondNotebook } from "./pond-notebook.js";
import { PondStreams, streamPrOf, type PondStreamsOptions } from "./pond-streams.js";
import { PondStreamsSnapshot } from "./pond-streams-snapshot.js";
import { createAttention, sqliteMarkers, type Attention } from "./attention.js";
import { feedAttention, storeReads } from "./attention-ports.js";
import { noWorkReader } from "./stream-ducks.js";
import { postStreamRef } from "./post-stream-ref.js";
import { ProjectPrefs, type IconEncoder } from "./project-prefs.js";
import { RememberedSetups } from "./remembered-setups.js";
import { Room, attachSqueakPosts, type RoomOptions } from "./room.js";
import { haikuFinishWriter } from "./room-finish.js";
import { haikuSummaryWriter } from "./room-handoff-summary.js";
import { TaskFolders, startTaskFolderSweep } from "./room-task-folder.js";
import type { RoomTasksOptions } from "./room-task-types.js";
import { RoomSummariser } from "./room-summary.js";
import { RoomTasks } from "./room-tasks.js";
import { RoomTrace } from "./room-trace.js";
import { RoomView } from "./room-view.js";
import { DEFAULT_HOST_PORT, mcpEndpointAt, NativeServer, type NativeServerOptions } from "./server.js";
import { SetUpCopies } from "./set-up-copies.js";
import { ShowRelay } from "./show-relay.js";
import { streamSetupApprover } from "./stream-setup-approval.js";
import { splitterOver } from "./task-split.js";
import type { VersionHistory } from "./version-history.js";
import { WorkspaceManager, type WorkspaceManagerOptions } from "./workspaces.js";
import { WorkspaceSources, type WorkspaceSourcesOptions } from "./workspace-sources.js";
import { startWorkUnits } from "./work-units.js";
import { streamChangesPort } from "./work-card-changes.js";
import type { NativeStore } from "./store.js";
import type { WorkReader } from "./work-state/index.js";
import type { WorkShell } from "./work-state/shell.js";

/**
 * The dependencies a daemon cannot do without. Everything else is built here, in dependency order, so the daemon and
 * its tests share one graph.
 */
export interface NativeDeps {
  store: NativeStore;
  /** Where Squeak keeps its files (prefs, roles, task folders, attachments, the hook token). */
  supportDir: string;
  /** The server's port; 0 picks a free one (tests). Default `DEFAULT_HOST_PORT`. */
  port?: number;
  /** The token file the control routes read. Default: the hook install's own. */
  tokenPath?: string;
  /**
   * Ponds (Flotilla) are one explicit optional dependency: absent means no Flotilla is constructed at all. `location`
   * is the cloud it talks to (absent: read from `supportDir`; null: none, local ponds only).
   */
  flotilla?: { location?: CloudLocation | null };
  /** File watchers on each Pond repository: only the live host asks for them. */
  watchStreams?: boolean;
}

/**
 * The true externals a test may swap: the clock, the agent runners, network and relay clients, paths and the git/gh
 * binaries. Never an internal module: the graph is always built here.
 */
export interface NativeOverrides {
  /** The clock the Notebook stamps its entries with (a test needs a strictly increasing one). */
  notebookClock?: () => number;
  /** The model call every Haiku fallback (chat titles, decider, splitter, finish lines, summaries) goes through. */
  titleCall?: TitleModelCall;
  /** Agent runners, idle clocks and the like (`runnerFactory`, `idleMs`, `projectsDir`, ...). */
  host?: Partial<HostOptions>;
  /** Paths and the git identity (`squeakRoot`, `gitUser`, ...). */
  workspaces?: Partial<WorkspaceManagerOptions>;
  /** Clock and attachment paths of the Room; `deliver`, `members` etc. only when a test stands in for what they reach. */
  room?: Partial<RoomOptions>;
  /** Ports the Tasks call out through (the decider, the splitter, `start`, `send`, ...). */
  tasks?: Partial<RoomTasksOptions>;
  /** The git and `gh` binaries the sources run. */
  sources?: Partial<WorkspaceSourcesOptions>;
  /** The git runner and clock of the Pond Dashboard's Streams. */
  pondStreams?: Partial<PondStreamsOptions>;
  /** `gh` for the git actions. */
  git?: Partial<GitActionsOptions>;
  /** GitHub (never a real repository in a test). */
  github?: GitHubAdapter;
  history?: VersionHistory;
  cleanup?: DiskCleanup;
  focus?: ChatFocus;
  pondChanges?: NativeServerOptions["pondChanges"];
  iconEncoder?: IconEncoder;
  /** Where the `/` list's discovery looks (a temp home). */
  commandsHome?: string;
  heartbeatMs?: number;
  /** false: no routine runs on its own (tests). */
  routines?: boolean;
  /** The Pond policy's verdict on writing straight to a Duck (`FlotillaService.duckMayMessage`); a test stands one in. */
  mayMessageDuck?: (projectId: string) => true | string;
  /** The Room mirror's inbound (`main.ts` sets it when a Pond is bound to Cliq). */
  mirrorInbound?: NativeServerOptions["mirrorInbound"];
  /** A stand-in for Flotilla's routes (the relay client side), when a test does not build the real service. */
  flotillaMount?: NativeServerOptions["flotilla"];
}

/** The one graph. `run()` is the daemon's life; a test calls `server.start()` and `server.stop()` on the same parts. */
export interface NativeGraph {
  store: NativeStore;
  host: SessionHost;
  workspaces: WorkspaceManager;
  sources: WorkspaceSources;
  placement: Placement;
  starter: ChatStarter;
  room: Room;
  tasks: RoomTasks;
  view: RoomView;
  board: PondBoard;
  files: PondFiles;
  notebook: PondNotebook;
  artifacts: Artifacts;
  showRelay: NativeServerOptions["showRelay"];
  taskFolders: TaskFolders;
  tools: AgentTools;
  git: GitActions;
  pondStreams: PondStreamsSnapshot;
  decider: ReturnType<typeof createDecider>;
  splitter: ReturnType<typeof splitterOver>;
  finishWriters: ReturnType<typeof createFinishWriters>;
  summaryWriters: ReturnType<typeof createSummaryWriters>;
  agentSettings: AgentSettings;
  prefs: ProjectPrefs;
  flotilla: Flotilla | null;
  /** What work is in (WorkState's reads and change feed): the one thing other modules receive. Shadow mode: nothing reads it yet. */
  work: WorkReader;
  /** What the person has seen and what needs them (attention.ts): the one place unread, dividers and marks are decided. */
  attention: Attention;
  /** The shell behind `work` (its writer, recovery): ports and tests only. */
  workShell: WorkShell;
  server: NativeServer;
  tokenPath: string;
  port: number;
  /**
   * The daemon's life: attach the observers, recover, start the host, then listen. Returns what ends it all, in order.
   * Tests do not call it: they get the same graph without the observers and timers.
   */
  run(): Promise<{ stop(): Promise<void> }>;
}

/**
 * Builds the native daemon's graph, in dependency order, once. `main.ts` and the tests both call this.
 *
 * Two references are late-bound, and they are the only ones: the server (its address, its pond directory and its
 * project removal are reached by the Room, the host and Flotilla, which the server itself is built from) and Flotilla
 * (built from the Room and the Tasks, yet the Room, the Board and the Tasks ask it who is Private and who the owner is).
 * Both live in `late` below; nothing else reaches forward. Everything git- and host-shaped (the pull request a card
 * shows, the decisions a card takes) is a plain value, because git is built before the Tasks.
 */
export function composeNative(deps: NativeDeps, overrides: NativeOverrides = {}): NativeGraph {
  const { store, supportDir } = deps;
  const port = deps.port ?? DEFAULT_HOST_PORT;
  const tokenPath = deps.tokenPath ?? defaultHookInstallPaths(supportDir).tokenPath;

  const late: {
    server: NativeServer | null;
    flotilla: Flotilla | null;
    tasks: RoomTasks | null;
    work: WorkReader | null;
  } = {
    server: null,
    flotilla: null,
    tasks: null,
    work: null,
  };
  /** What Flotilla answers, or the quiet answer when no Flotilla is running. */
  const ponds = {
    ownerName: (): string | null => late.flotilla?.service?.identity.name ?? null,
    standing: (projectId: string, authorId: string) => late.flotilla?.service?.authorStanding(projectId, authorId),
    accessRequests: (projectId: string) => late.flotilla?.service?.ownerRequests(projectId) ?? [],
    isPrivate: (projectId: string, sessionId: string): boolean =>
      late.flotilla?.service?.isPrivateDuck(projectId, sessionId) ?? false,
    mayMessage: (projectId: string): true | string => late.flotilla?.service?.duckMayMessage(projectId) ?? true,
    mayStart: (projectId: string, sessionId: string) =>
      late.flotilla?.service?.duckMayStart(projectId, sessionId) ?? { ok: true as const },
  };

  const agentSettings = new AgentSettings(supportDir);
  let titleCallMemo: TitleModelCall | null = null;
  /** Haiku, built on first use (or the test's stand-in). */
  const haiku = (): TitleModelCall => (titleCallMemo ??= overrides.titleCall ?? defaultTitleCall());
  const onDevice = (fallback: TitleModelCall) =>
    onDeviceTitleCall({
      setting: () => agentSettings.get().deciderModel,
      helper: () => resolveDeciderHelper({ dirs: deciderHelperDirs(supportDir) }),
      fallback,
    });

  // ---- the host ----
  const host = new SessionHost({
    store,
    // Before the server exists (host.start() restarts queued turns) the address is still known: never run without tools.
    mcpFor: (id) => late.server?.mcpEndpoint(id) ?? mcpEndpointAt(tokenPath, port, id),
    extraMcp: () => readAddonMcpServers(supportDir),
    claudeAiConnectors: () => new AgentSettings(supportDir).get().claudeAiConnectors,
    ownerName: ponds.ownerName,
    onStopped: (id, by) => late.tasks?.noteStopped(id, by),
    titleCall: onDevice(overrides.titleCall ?? defaultTitleCall()),
    ...overrides.host,
  });

  // ---- model ports ----
  const summaryWriters = createSummaryWriters({
    setting: () => agentSettings.get().deciderModel,
    helper: () => resolveDeciderHelper({ dirs: deciderHelperDirs(supportDir) }),
    haiku: haikuSummaryWriter(haiku),
  });
  const finishWriters = createFinishWriters({
    setting: () => agentSettings.get().deciderModel,
    helper: () => resolveDeciderHelper({ dirs: deciderHelperDirs(supportDir) }),
    haiku: haikuFinishWriter(haiku),
  });
  // Routing a new Task: this Mac's own models by default (the bundled squeak-decider helper), Haiku by the setting or
  // whenever the helper cannot answer. The setting is read on every Task, so a change needs no restart.
  const decider = createDecider({
    setting: () => agentSettings.get().deciderModel,
    helper: () => resolveDeciderHelper({ dirs: deciderHelperDirs(supportDir) }),
    haiku: haikuDecider(haiku),
    onModelError: (error) => logger.warn("decider model failed", { error: String(error) }),
  });
  // Spec 30: a plan-first Task may be split once, on this Mac's own model, else Haiku (the same call as chat titles).
  const splitter = splitterOver(() => onDevice(haiku()));

  // ---- workspaces, placement, streams, git ----
  const workspaces = new WorkspaceManager({
    store,
    setUpCopies: new SetUpCopies(supportDir),
    ...overrides.workspaces,
  });
  const sources = new WorkspaceSources({ store, workspaces, ...overrides.sources });
  const placement = new Placement({ store, workspaces, sources });
  const defaultStreams = new PondStreams({
    store,
    placement,
    workspaces,
    // The live WorkState is built later (the Tasks make it): reads go to it once bound. PondStreams only reads (`ducksOf`).
    work: {
      duck: (id) => (late.work ?? noWorkReader).duck(id),
      task: (id) => (late.work ?? noWorkReader).task(id),
      ducksOf: (pondId) => (late.work ?? noWorkReader).ducksOf(pondId),
      watch: (fn) => (late.work ?? noWorkReader).watch(fn),
    },
    ...(deps.watchStreams ? { watch: true } : {}),
    ...overrides.pondStreams,
  });
  // Auto-clean of merged Finished Streams runs only in the live host (the one that also watches Git), on the snapshot's timer.
  const pondStreams = new PondStreamsSnapshot({
    store,
    streams: defaultStreams,
    ...(deps.watchStreams ? { autoClean: true } : {}),
  });

  // ---- the Room ----
  const room: Room = new Room({
    store,
    summaryWriters,
    ownerName: ponds.ownerName,
    standing: ponds.standing,
    attachmentsDir: path.join(supportDir, "room-attachments"),
    mentionsWanted: () => {
      const active = new NotificationChoicesStore(supportDir).active();
      return !active || noticeWanted(active, "mention");
    },
    members: (id) => late.server?.pondMembers(id) ?? 0,
    streamOf: (session) => postStreamRef(store, session, (folder: string) => defaultStreams.cachedPullRequest(folder)),
    helpers: (id) => host.helpersOf(id),
    work: () => late.work ?? undefined,
    accessRequests: ponds.accessRequests,
    deliver: async (id, text, o) => {
      if (o?.woke) await restoreWoken(id);
      // A reply in a Task's thread, else an @mention: both wake the Duck and neither starts or drives a Task.
      const duckId = store.duckBySession(id)?.id ?? id;
      const origin: TurnOrigin = o?.fromRoom?.threadId
        ? { kind: "thread", duckId, postId: o.fromRoom.postId }
        : o?.fromRoom
          ? { kind: "mention", postId: o.fromRoom.postId }
          : { kind: "thread", duckId };
      return host.send(id, text, {
        origin,
        room: true,
        mode: "steer",
        ...(o?.fromRoom ? { fromRoom: o.fromRoom } : {}),
        ...(o?.author ? { author: o.author } : {}),
        ...(o?.onSteered ? { onSteered: o.onSteered } : {}),
      });
    },
    ...overrides.room,
  });

  // ---- starting chats ----
  // One place starts every chat: the tasks, the agent tools, the Planner and the routes all go through the starter.
  const starter = new ChatStarter({ store, host, workspaces, placement, room, supportDir });

  const git = new GitActions({
    store,
    workspaces,
    send: (id, text) => host.send(id, text, { origin: SQUEAK_AUTO }),
    create: (spec) => starter.create({ ...spec, origin: SQUEAK_AUTO }),
    onPullRequest: (workspaceId, state) => pondStreams.pullRequest(workspaceId, state),
    ...overrides.git,
  });
  // The Pond Dashboard's per-Stream pull request comes from the same cache the git routes read.
  defaultStreams.setPullRequestReader(async (folder, workspaceId) => {
    const pr = await git.pullRequestOf(folder, workspaceId);
    return pr ? streamPrOf(pr) : null;
  });

  // ---- moving a Duck back into the Pond (the Mac's banner, the agent tool and a woken chat all use it) ----
  const returnToPond = async (id: string) => {
    const { place, joined, note } = await placement.returnToPond(id);
    const session = await host.recoverStream(
      id,
      { cwd: place.cwd, workspaceId: place.workspaceId, branch: place.branch },
      note,
      joined,
    );
    const duck = store.duckBySession(id);
    if (duck) room.emitDuck(duck.id);
    return { place, note, session };
  };
  /** A Duck woken from Closed whose Stream folder was cleaned up while it rested gets a working copy of its branch again. */
  const restoreWoken = async (id: string): Promise<void> => {
    const s = store.getSession(id);
    if (!s || !host.streamMissingOf(s)) return;
    try {
      await returnToPond(id);
    } catch (error) {
      logHostError(`restore ${id}`, error);
    }
  };
  /** The agent tool's recovery: the same move, answered in words. */
  const recoverStream = async (id: string): Promise<string> => {
    try {
      const { note } = await returnToPond(id);
      return `${note} The chat carries on there with its history.`;
    } catch (error) {
      if (error instanceof PlacementError) throw new Error(error.message, { cause: error });
      throw error;
    }
  };
  host.streamRecovery = async (id) => {
    if (ducksOwnBranch()) await returnToPond(id);
  };

  // ---- notes, files, the Board ----
  const notebook = new PondNotebook(store, overrides.notebookClock);
  // One artifact list and one open-in-app relay: the server routes and the agent tools (`show`) share them.
  const artifacts = new Artifacts({ store });
  const showRelay = new ShowRelay();
  const taskFolders = new TaskFolders(supportDir);
  // The Board (spec 30): what each Duck is on and where, written from facts and `set_scope`; the decider and the briefings read it.
  const files = new PondFiles(store);
  const board = new PondBoard({
    store,
    room,
    workingTaskId: (sessionId) => late.tasks?.workingTaskOf(sessionId)?.task.id ?? null,
    isPrivate: ponds.isPrivate,
    files,
  });

  // ---- the Duck's hand-over notes and lessons (flag `handoverNote`) ----
  const handover = new HandoverNote({
    store,
    room,
    threadOf: (sessionId) => late.tasks?.currentFor(sessionId)?.messageId ?? null,
  });
  const lessons = new MemoryLessons({
    store,
    room,
    notebook,
    workingTaskOf: (id) => late.tasks?.workingTaskOf(id) ?? null,
  });

  // ---- the Tasks ----
  const tasks = new RoomTasks({
    isPrivate: (sessionId, projectId) => ponds.isPrivate(projectId, sessionId),
    store,
    room,
    work: () => late.work ?? undefined,
    send: (id, text, o) =>
      host.send(id, text, {
        origin: o.origin,
        room: true,
        ...(o?.fromRoom ? { fromRoom: o.fromRoom } : {}),
        ...(o?.author ? { author: o.author } : {}),
      }),
    newThread: (projectId, text, title, attach, taskId) => starter.taskThread(projectId, text, title, attach, taskId),
    notebook: (projectId) => notebook.forBriefing(projectId),
    board,
    files,
    folders: taskFolders,
    interrupt: (id) => host.interrupt(id),
    start: (spec) => starter.startDuck(spec),
    setMode: (id, mode) => host.setMode(id, mode),
    roles: (projectId) => starter.roles(projectId).roles,
    newBranch: (projectId, text) => starter.newBranch(projectId, text),
    checkBranch: (projectId, branch) => starter.checkBranch(projectId, branch),
    settings: (projectId) => {
      const project = store.getProject(projectId);
      const e = project ? workspaces.settingsFor(project).effective : null;
      return { askBeforeStarting: e?.askBeforeStarting ?? false, maxWorkingDucks: e?.maxWorkingDucks ?? 4 };
    },
    decider,
    splitter,
    onTaskDone: (id) => host.titleTaskDone(id),
    // A Duck that finishes a Task without posting gets its Room message written: on-device, else Haiku.
    finishWriters,
    contextPercent: (s) => host.contextOf(s)?.percent ?? null,
    // Git and the host are built before the Tasks, so the cards read them as plain values.
    pullRequest: (sessionId) => {
      const cwd = store.getSession(sessionId)?.cwd;
      return cwd ? git.cachedPullRequest(cwd) : null;
    },
    // A card's file chips: the Duck's Stream against its target, read by the same reader as the inspector.
    taskChanges: streamChangesPort(store),
    countsPath: path.join(supportDir, "work-card-counts.json"),
    thumbsDir: path.join(supportDir, "thumbs"),
    decisionPorts: () => ({
      respond: (requestId, input) => host.respond(requestId, input),
      merge: (sessionId) => git.merge(sessionId),
    }),
    beforeHandOff: (sessionId) => {
      handover.write(sessionId, "handoff");
      lessons.write(sessionId);
    },
    ...overrides.tasks,
  });
  late.tasks = tasks;
  host.settledCaption = (sessionId) => tasks.settledCaption(sessionId);
  // A Duck's room posts about its work become work cards; the legacy migrations still owed run now (once each).
  startWorkUnits({ store, room, tasks });

  // ---- WorkState (design 7): the one writer of a Task; its ports listen to the host, its sink runs the turn effects ----
  // The Tasks built it. The back-fill is the migration after the card ones just run, and comes before any event flows.
  const workShell = tasks.workShell;
  workShell.backfill();
  workShell.attach(host);
  late.work = workShell.reader;
  // A Duck's working state changed (a turn began or ended, a Duckling came or went): its thread frame goes out again, so a
  // Duck that finished never stays "working" on a screen that heard nothing.
  workShell.work.watch((c) => {
    if (c.kind === "duck") room.emitDuck(c.id);
  });
  // What is in a Room: the page, the moments, the away list, the live push and the Member publish all read this.
  const view = new RoomView({ store, room, tasks });

  // ---- Attention (design 4): per-scope unread, dividers and marks; fed by Room posts and Duck replies ----
  try {
    store.migrateAttentionMarkers(); // `attention-markers-1`: today's once_flags markers, once
  } catch (error) {
    logger.warn("attention markers copy failed", { error: String(error) });
  }
  const attention = createAttention({
    markers: sqliteMarkers(store),
    work: workShell.work,
    ...storeReads(store, () => room.ownerName()),
    duckOfChat: (sessionId) => store.duckBySession(sessionId)?.id ?? null,
  });
  // Subscribed here, not in `run`, so a composed graph without `run` (tests) feeds it too; `stop` unsubscribes.
  const stopAttention = feedAttention({ attention, store, room, host });

  // ---- what the workspaces and the host do on the server's behalf ----
  // A new workspace's first message waits for its setup script; the first message names the branch.
  workspaces.on("setup-settled", (ws: { id: string }, failure: string | null) => {
    void host.workspaceSettled(ws.id, failure).catch(() => undefined);
  });
  // A new Stream's setup commands run under the starting Duck's approvals (11.6a).
  workspaces.setSetupApprover(
    streamSetupApprover({
      store,
      request: (id, kind, payload) => host.requestApproval(id, kind, payload),
      remembered: new RememberedSetups(supportDir),
      announce: (duck, text) => void room.agentPost(duck, { kind: "message", text }),
      nameOf: (duck) => room.duckName(duck),
    }),
  );
  host.beforeTurn = (session, text) => void workspaces.renameBranchFromMessage(session, text);

  // ---- the agent tools ----
  const prefs = new ProjectPrefs(supportDir, overrides.iconEncoder);
  const flotillaOn = deps.flotilla !== undefined;
  const tools = new AgentTools({
    store,
    workspaces,
    send: (id, text) => host.send(id, text, { origin: { kind: "auto", by: "agent" } }),
    create: (spec) => starter.create(spec),
    // `start_chat` asks the Pond policy (spec 22.4) and takes the Pond's defaults when it has no chat of that kind.
    ...(flotillaOn ? { startGate: ponds.mayStart } : {}),
    defaultsFor: (projectId) => starter.defaultsFor(projectId),
    post: (id, kind, payload) => host.post(id, kind, payload),
    room,
    tasks,
    notebook,
    board,
    placement,
    recoverStream,
    artifactShown: (projectId) => artifacts.changed(projectId),
    openShown: (req) => showRelay.request(req),
    pond: {
      prefs,
      // A Ripple needs the cloud: a local pond has none, so only a published pond gets one.
      ...(flotillaOn
        ? {
            ripple: async (projectId: string, projectName: string, text: string, by?: string) => {
              const service = late.flotilla?.service;
              if (!service) return;
              const pond = service.ensureLocalPond({ name: projectName, projectId });
              if (pond.local) {
                logger.info("pond upkeep: local pond, no Ripple", { pond: pond.id });
                return;
              }
              await service.ripple(pond.id, text, by ? { id: `agent:${by.toLowerCase()}`, name: by } : undefined);
            },
          }
        : {}),
    },
  });

  // ---- Flotilla: the one optional dependency ----
  const flotilla: Flotilla | null = deps.flotilla
    ? createFlotilla(
        {
          host,
          starter,
          store,
          workspaces,
          sources,
          tools,
          supportDir,
          room,
          tasks,
          view,
          notebook,
          // A local Pond's Delete is Remove from Squeak: the server's own removal (busy chats refuse with its sentence).
          removeProject: async (projectId) => {
            late.server?.removeProject(projectId);
          },
        },
        deps.flotilla.location,
      )
    : null;
  late.flotilla = flotilla;

  // ---- the server ----
  const server = new NativeServer({
    work: workShell.work,
    host,
    store,
    workspaces,
    sources,
    placement,
    starter,
    pondStreams,
    room,
    tasks,
    view,
    attention,
    notebook,
    board,
    artifacts,
    showRelay,
    tools,
    git,
    prefs,
    agentSettings,
    supportDir,
    tokenPath,
    port,
    returnToPond,
    restoreWoken,
    flotilla: overrides.flotillaMount ?? flotilla,
    mayMessageDuck: overrides.mayMessageDuck ?? ponds.mayMessage,
    ...(overrides.mirrorInbound ? { mirrorInbound: overrides.mirrorInbound } : {}),
    ...(overrides.github ? { github: overrides.github } : {}),
    ...(overrides.history ? { history: overrides.history } : {}),
    ...(overrides.cleanup ? { cleanup: overrides.cleanup } : {}),
    ...(overrides.focus ? { focus: overrides.focus } : {}),
    ...(overrides.pondChanges ? { pondChanges: overrides.pondChanges } : {}),
    ...(overrides.commandsHome ? { commandsHome: overrides.commandsHome } : {}),
    ...(overrides.heartbeatMs !== undefined ? { heartbeatMs: overrides.heartbeatMs } : {}),
    ...(overrides.routines !== undefined ? { routines: overrides.routines } : {}),
  });
  late.server = server;

  const run = async (): Promise<{ stop(): Promise<void> }> => {
    attachSqueakPosts(host, store, room);
    try {
      store.dropSqueakTurnPosts();
    } catch {
      /* only tidying old noise */
    }
    new RoomSummariser({ host, store, room }).start();
    tasks.attach(host);
    // 19.16b (flag `taskFolder`): folders of Tasks done or dropped over 30 days ago go, at start and then daily.
    const stopFolderSweep = startTaskFolderSweep(taskFolders, (id) => tasks.get(id)?.task ?? null);
    // 21.16 (flag `handoverNote`): before a chat compacts or a Duck hands its Task on, a short note goes into the Task's thread.
    handover.attach(host);
    // 21.18 (same flag): at those two points a Duck also saves up to two lasting lessons to Memory, as `remember` would.
    lessons.attach(host);
    // The Milestone card (spec 29). A private Duck leaves nothing: the Pond's private flag lives in Flotilla.
    new RoomTrace({
      store,
      room,
      isPrivate: (sessionId, projectId) => ponds.isPrivate(projectId, sessionId),
      // Models word each Milestone (RoomVoice-checked); the fixed wording is the fallback.
      writers: () => finishWriters,
      // A Task's Milestones go on its Task card (spec 29).
      task: {
        has: (sessionId) => tasks.workingTaskOf(sessionId) !== null,
        add: (sessionId, line) => tasks.addMilestone(sessionId, line),
        next: (sessionId, line) => tasks.setNextStep(sessionId, line),
      },
    }).attach(host);
    workspaces.recover();
    // WorkState: replay each chat's timeline past its cursor, then keep time (before the host can emit anything).
    workShell.recover();
    workShell.start();
    host.start();
    await server.start();
    return {
      stop: async () => {
        flotilla?.stop();
        stopAttention();
        attention.dispose();
        workShell.dispose();
        stopFolderSweep();
        await server.stop();
        await workspaces.shutdown();
        await host.stop();
        store.close();
      },
    };
  };

  return {
    store,
    host,
    workspaces,
    sources,
    placement,
    starter,
    room,
    tasks,
    view,
    board,
    files,
    notebook,
    artifacts,
    showRelay,
    taskFolders,
    tools,
    git,
    pondStreams,
    decider,
    splitter,
    finishWriters,
    summaryWriters,
    agentSettings,
    prefs,
    flotilla,
    work: workShell.reader,
    attention,
    workShell,
    server,
    tokenPath,
    port,
    run,
  };
}
