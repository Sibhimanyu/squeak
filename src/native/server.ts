import { flag } from "../squeak/flags.js";
import { classify, isBusyStatus, isWaitingStatus } from "../shared/chat-status.js";
import { buildDirectory, type DirSession, type PondDirectory } from "../flotilla/directory.js";
import { AgentSettings } from "./agent-settings.js";
import { squeakPluginPath } from "./agent-plugin.js";
import { discoverSlashEntries } from "./slash-commands.js";
import { MAX_ICON_BYTES, PrefsError, ProjectPrefs } from "./project-prefs.js";
import http from "node:http";

import { DiskCleanup } from "./disk-cleanup.js";
import { HookIngressServer } from "../fleet/hook-ingress.js";
import { HttpError, type RouteInfo } from "../shared/router.js";
import { Artifacts } from "./artifacts.js";
import { ShowRelay } from "./show-relay.js";
import { CanvasError, CanvasWatcher, listCanvasesIn, resolveCanvasDir, type CanvasSummary } from "./canvases.js";
import { ChatStarter } from "./chat-starter.js";
import { ChatFocus } from "./focus.js";
import { AgentTools, handleMcpMessage, mcpTokenFor, mcpTokenValid, type McpEndpoint } from "./agent-tools.js";
import { GitActionError, GitActions } from "./git-actions.js";
import { CheckWorkCache } from "./check-work.js";
import { readConductorJson, SettingsError } from "./project-settings.js";
import { HostError, logHostError, type HostEvent, type SessionHost } from "./host.js";
import type { NativeStore, RoomPostRow } from "./store.js";
import { Room } from "./room.js";
import { MemorySeen } from "./memory-seen.js";
import { NotificationChoicesStore } from "./notification-choices.js";
import { PondNotebook } from "./pond-notebook.js";
import type { PondBoard } from "./pond-board.js";
import { RoomTasks, type RoomTask } from "./room-tasks.js";
import { WorkspaceError, WorkspaceManager } from "./workspaces.js";
import { RepoPickers, WorkspaceSources, type WorkspaceSource } from "./workspace-sources.js";
import { checkWorkSplit, splitBrief } from "../fleet/work-split.js";
import { Planner, PlannerError } from "./planner.js";
import { GitPond, ghAdapter, type GitHubAdapter } from "./git-pond.js";
import { VersionHistory } from "./version-history.js";
import { PondChangesReader } from "./pond-changes.js";
import { ducksOwnBranch, Placement, PlacementError } from "./placement.js";
import { pondOf } from "./pond-of.js";
import type { RepoChange } from "./repo-state.js";
import { PondStreamsSnapshot } from "./pond-streams-snapshot.js";
import { logger } from "../utils/logger.js";
import { registerDuckRoutes } from "./routes/ducks.js";
import { registerCanvasRoutes } from "./routes/canvases.js";
import { decodeKey, NativeRoutes, safeEquals, str, TOKEN_HEADER } from "./routes/http-adapter.js";
import { registerPondDataRoutes } from "./routes/pond-data.js";
import { registerProjectRoutes } from "./routes/projects.js";
import { registerRoomRoutes } from "./routes/room.js";
import { CONN_HEADER, registerAttentionRoutes } from "./routes/attention.js";
import type { Attention, Scope } from "./attention.js";
import type { WorkReader, WorkState } from "./work-state/index.js";
import { RoomView } from "./room-view.js";
import { registerSessionRoutes } from "./routes/sessions.js";
import { registerSettingsRoutes } from "./routes/settings.js";
import { registerStreamRoutes } from "./routes/streams.js";
import { registerTaskRoutes } from "./routes/tasks.js";
import { registerUtilityRoutes } from "./routes/utility.js";

export const DEFAULT_HOST_PORT = 8479;
/** A request slower than this is logged with its route, so a stall is visible after the fact. */
export const SLOW_REQUEST_MS = 500;
const DIRECTORY_TTL_MS = 750;
const MAX_BODY = 1024 * 1024;

export interface NativeServerOptions {
  host: SessionHost;
  store: NativeStore;
  workspaces: WorkspaceManager;
  /** The same token file the ingress's /control routes use. */
  tokenPath: string;
  port?: number;
  /** SSE keep-alive comment interval. */
  heartbeatMs?: number;
  /**
   * The graph below is built once, in `compose.ts` (`composeNative`), for the daemon and for tests alike: the server
   * builds none of it and sets nothing on the host.
   */
  git: GitActions;
  tools: AgentTools;
  sources: WorkspaceSources;
  placement: Placement;
  pondStreams: PondStreamsSnapshot;
  starter: ChatStarter;
  room: Room;
  tasks: RoomTasks;
  view: RoomView;
  /** What the person has seen and what needs them (attention.ts); the Room stream carries its frames. */
  attention: Attention;
  /** What work is in: the Room stream sends one `work` frame per Task and per Duck change. Absent: no `work` frames. */
  work?: WorkReader & Partial<Pick<WorkState, "read">>;
  notebook: PondNotebook;
  board: PondBoard;
  artifacts: Artifacts;
  showRelay: ShowRelay;
  /** Where project-prefs.json and project-icons/ live, and the settings and prefs over it. */
  supportDir: string;
  prefs: ProjectPrefs;
  agentSettings: AgentSettings;
  /** Moves a Duck back into its Pond (the Mac's banner), and does so for a woken chat whose Stream was cleaned up. */
  returnToPond: (id: string) => Promise<ReturnedToPond>;
  restoreWoken: (id: string) => Promise<void>;
  /** The Pond policy's verdict on this Mac's person writing straight to a Duck: `true`, or the refusal sentence. */
  mayMessageDuck?: (projectId: string) => true | string;
  /** The Room mirror's inbound (the daemon forwards a mirrored chat's message or a bridge result here). Absent: 404. */
  mirrorInbound?: (
    body: Record<string, unknown>,
  ) => Promise<Record<string, unknown> | null> | Record<string, unknown> | null;
  /** Flotilla's routes (`src/flotilla`), only when it is on. */
  flotilla?: {
    handle(ctx: import("../flotilla/mount.js").RouteContext): Promise<boolean>;
    projectRemovalBlock?(projectId: string): string | null;
    /** Ends the project's shared Pond the way PondEnding offers (Delete for everyone), cloud first; throws a plain sentence. */
    endProjectPond?(projectId: string): Promise<void>;
    projectRemoved?(projectId: string): void;
    /** The pond records the directory is built from (`FlotillaService.directoryRecords`). */
    records?(): Promise<import("../flotilla/directory.js").DirRecord[]>;
  } | null;
  /** Tests point the `/` list's discovery at a temp home; default is the user's. */
  commandsHome?: string;
  /** Which chat the Mac has in front (01.5b); tests inject one with a clock. */
  focus?: ChatFocus;
  /** false: no routine runs on its own (tests). */
  routines?: boolean;
  /** Tests inject one with a fake Trash and `gh`; default runs against the workspaces root. */
  cleanup?: DiskCleanup;
  /** Tests inject one with a fake git; default runs the real one. */
  history?: VersionHistory;
  /** Tests inject a fake GitHub; default is the Mac's `gh` sign-in. Never create a real repository in a test. */
  github?: GitHubAdapter;
  /** Tests inject one with a small file cap or a counting git; default reads with the real one. */
  pondChanges?: (room: Room) => PondChangesReader;
}

/** What moving a Duck back into its Pond answers (`placement.returnToPond` and the recovered session). */
export type ReturnedToPond = {
  place: Awaited<ReturnType<Placement["returnToPond"]>>["place"];
  note: string;
  session: Awaited<ReturnType<SessionHost["recoverStream"]>>;
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function readSource(v: unknown): WorkspaceSource {
  if (!isRecord(v)) throw new HttpError(400, "from must be an object");
  const kind = v.kind;
  if ((kind === "branch" || kind === "base") && typeof v.branch === "string" && v.branch) {
    return { kind, branch: v.branch };
  }
  if ((kind === "pr" || kind === "issue") && typeof v.number === "number" && Number.isInteger(v.number)) {
    return { kind, number: v.number };
  }
  throw new HttpError(400, "from is { kind: branch|base, branch } or { kind: pr|issue, number }");
}

/** An optional typed branch name (checked against git when the workspace is made). */
function optionalBranch(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string" || !v.trim() || v.length > 200) throw new HttpError(400, "branch must be a branch name");
  return v;
}

/** An optional typed stream name: it becomes the title, and is slugged for the folder and the branch. */
function optionalTitle(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string" || v.length > 120) throw new HttpError(400, "name must be text up to 120 characters");
  return v.trim() || undefined;
}

/**
 * Where chat `sessionId`'s agent reaches Squeak's tools on a host that listens (or is about to) on `port`. The address
 * and token are fixed before the server starts, so a chat started during startup (a message queued behind a stopped
 * turn) still gets the tools; with none, the agent would run all its life without them.
 */
export function mcpEndpointAt(tokenPath: string, port: number, sessionId: string): McpEndpoint {
  return {
    url: `http://127.0.0.1:${port}/mcp/${sessionId}`,
    token: mcpTokenFor(HookIngressServer.ensureToken(tokenPath), sessionId),
  };
}

/** Loopback only, token on every route, no CORS header: any web page can reach 127.0.0.1. */
export class NativeServer {
  private server: http.Server | null = null;
  private token = "";

  private readonly git: GitActions;
  private readonly pondChanges: PondChangesReader;
  private readonly tools: AgentTools;
  private readonly sources: WorkspaceSources;
  /** The one way a Duck's chat starts (placement, model, Duck link); the routes only parse and map errors. */
  readonly starter: ChatStarter;
  /** Ducks own their branch (flag): place requests, moves, clean-up of unused working copies. */
  readonly placement: Placement;
  readonly pondStreams: PondStreamsSnapshot;
  private placementTimer: NodeJS.Timeout | null = null;
  private readonly pickers: RepoPickers;
  readonly planner: Planner;
  private readonly prefs: ProjectPrefs;
  private readonly agentSettings: AgentSettings;
  private readonly cleanup: DiskCleanup;
  private readonly history: VersionHistory;
  private readonly gitPond: GitPond;
  readonly room: Room;
  private readonly focus: ChatFocus;
  readonly tasks: RoomTasks;
  readonly view: RoomView;
  private readonly attention: Attention;
  private readonly github: GitHubAdapter;
  private readonly artifacts: Artifacts;
  private readonly showRelay: ShowRelay;
  private readonly canvasWatcher = new CanvasWatcher();
  private readonly notebook: PondNotebook;
  /** When the person last opened each Pond's Memory (10.3); absent without a support dir. */
  private readonly memorySeen: MemorySeen | null;
  /** The routes moved out of the ladder (`routes/*`), tried before it. */
  private readonly native: NativeRoutes;

  constructor(private readonly options: NativeServerOptions) {
    const { host, workspaces } = options;
    this.focus = options.focus ?? new ChatFocus();
    this.history = options.history ?? new VersionHistory(options.store);
    this.github = options.github ?? ghAdapter;
    this.gitPond = new GitPond(options.store, this.history, this.github);
    this.artifacts = options.artifacts;
    this.notebook = options.notebook;
    this.memorySeen = new MemorySeen(options.supportDir, options.store);
    this.showRelay = options.showRelay;
    this.room = options.room;
    this.pondChanges =
      options.pondChanges?.(this.room) ?? new PondChangesReader({ store: options.store, room: this.room });
    this.sources = options.sources;
    this.placement = options.placement;
    this.pondStreams = options.pondStreams;
    this.starter = options.starter;
    this.tasks = options.tasks;
    this.view = options.view;
    this.attention = options.attention;
    this.cleanup = options.cleanup ?? new DiskCleanup({ store: options.store, folders: workspaces.folders });
    this.agentSettings = options.agentSettings;
    this.prefs = options.prefs;
    this.git = options.git;
    this.pickers = new RepoPickers({ store: options.store });
    this.planner = new Planner(options.store, (spec) => this.starter.startPlanned(spec));
    this.tools = options.tools;
    this.native = new NativeRoutes({ token: () => this.token, readBody: (req, max) => this.body(req, max) });
    registerSessionRoutes(this.native, {
      host,
      store: options.store,
      room: this.room,
      git: this.git,
      tasks: this.tasks,
      createSession: (body) => this.createSession(body),
      restoreWoken: (id) => this.options.restoreWoken(id),
      returnToPond: (id) => this.options.returnToPond(id),
      diskSlashEntries: (cwd) => this.diskSlashEntries(cwd),
    });
    registerDuckRoutes(this.native, {
      host,
      store: options.store,
      room: this.room,
      placement: this.placement,
      starter: this.starter,
    });
    registerProjectRoutes(this.native, {
      store: options.store,
      workspaces,
      pondChanges: this.pondChanges,
      pondStreams: this.pondStreams,
      history: this.history,
      gitPond: this.gitPond,
      pickers: this.pickers,
      sources: this.sources,
      prefsView: (key) => this.prefsView(key),
      cleanup: this.cleanup,
      refuseWhileBusy: (id) => this.refuseWhileBusy(id),
      removeProject: (id) => this.removeProject(id),
      projectRemovalBlock: (id) => this.options.flotilla?.projectRemovalBlock?.(id),
      endProjectPond: (id) => this.options.flotilla?.endProjectPond?.(id),
    });
    registerRoomRoutes(this.native, {
      store: options.store,
      room: this.room,
      tasks: this.tasks,
      view: this.view,
      attention: options.attention,
      ...(options.work ? { work: options.work } : {}),
      host,
      restoreWoken: (id) => this.options.restoreWoken(id),
      mayMessageDuck: (id) => this.options.mayMessageDuck?.(id) ?? true,
      mirrorInbound: (body) => this.options.mirrorInbound?.(body) ?? null,
      memberNames: (id) => this.directoryLast?.value.ponds.find((p) => p.id === id)?.members.map((m) => m.name) ?? [],
    });
    registerAttentionRoutes(this.native, { attention: options.attention });
    registerTaskRoutes(this.native, { store: options.store, tasks: this.tasks });
    registerCanvasRoutes(this.native, {
      store: options.store,
      artifacts: this.artifacts,
      canvasesOf: (id) => this.canvasesOf(id),
      canvasDir: (candidate) => this.canvasDir(candidate),
    });
    registerPondDataRoutes(this.native, {
      store: options.store,
      notebook: this.notebook,
      memorySeen: this.memorySeen,
      board: options.board,
      starter: this.starter,
      planner: this.planner,
    });
    registerSettingsRoutes(this.native, {
      store: options.store,
      workspaces,
      tasks: this.tasks,
      focus: this.focus,
      prefs: this.prefs,
      agentSettings: this.agentSettings,
      notificationChoices: new NotificationChoicesStore(options.supportDir),
      directory: () => this.directory(),
      prefsView: (key) => this.prefsView(key),
    });
    registerStreamRoutes(this.native, {
      host,
      store: options.store,
      workspaces,
      pondChanges: this.pondChanges,
      git: this.git,
      cleanup: this.cleanup,
    });
    registerUtilityRoutes(this.native, {
      store: options.store,
      cleanup: this.cleanup,
      github: this.github,
      showRelay: this.showRelay,
      diskSlashEntries: (cwd) => this.diskSlashEntries(cwd),
    });
  }

  async start(): Promise<number> {
    this.token = HookIngressServer.ensureToken(this.options.tokenPath);
    this.server = http.createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(this.options.port ?? DEFAULT_HOST_PORT, "127.0.0.1", resolve);
    });
    if (this.options.routines !== false) {
      this.planner.start();
      // Working copies nobody uses leave on their own (flag on only; the old Archive path is untouched otherwise).
      this.placementTimer = setInterval(() => {
        if (ducksOwnBranch()) void this.placement.cleanup().catch(() => undefined);
      }, 15 * 60_000);
      this.placementTimer.unref();
    }
    return (this.server.address() as { port: number }).port;
  }

  /** Every route the shared router serves; the route-coverage test pins it against the full list. */
  routeTable(): RouteInfo[] {
    return this.native.router.describe();
  }

  async stop(): Promise<void> {
    this.planner.stop();
    this.artifacts.close();
    this.canvasWatcher.close();
    this.pondStreams.stop();
    if (this.placementTimer) clearInterval(this.placementTimer);
    this.placementTimer = null;
    const server = this.server;
    this.server = null;
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  /** Where chat `sessionId`'s agent reaches Squeak's tools; null until the server listens. */
  mcpEndpoint(sessionId: string): McpEndpoint | null {
    const address = this.server?.address();
    if (!this.token || !address || typeof address === "string") return null;
    return { url: `http://127.0.0.1:${address.port}/mcp/${sessionId}`, token: mcpTokenFor(this.token, sessionId) };
  }

  /** `/mcp/<session id>`: a chat's own agent, by its bearer token (never the control token). JSON responses only. */
  private async handleMcp(req: http.IncomingMessage, res: http.ServerResponse, sessionId: string): Promise<void> {
    const auth = req.headers.authorization ?? "";
    const bearer = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    if (
      !this.token ||
      !bearer ||
      !mcpTokenValid(this.token, sessionId, bearer) ||
      !this.options.store.getSession(sessionId)
    ) {
      res.writeHead(401).end();
      req.resume();
      return;
    }
    if (req.method !== "POST") {
      // No server-to-client stream: tools only.
      res.writeHead(405, { allow: "POST" }).end();
      req.resume();
      return;
    }
    let message: unknown;
    try {
      message = await this.body(req);
    } catch (error) {
      this.json(res, error instanceof HttpError ? error.status : 400, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      });
      return;
    }
    const reply = await handleMcpMessage(this.tools, sessionId, message);
    if (!reply) {
      res.writeHead(202).end();
      return;
    }
    this.json(res, 200, reply);
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const mcp = /^\/mcp\/([A-Za-z0-9-]{1,64})\/?$/.exec(new URL(req.url ?? "/", "http://127.0.0.1").pathname);
    if (mcp) {
      try {
        await this.handleMcp(req, res, mcp[1]!);
      } catch (error) {
        logHostError(`${req.method} /mcp`, error);
        if (!res.headersSent)
          this.json(res, 500, { jsonrpc: "2.0", id: null, error: { code: -32603, message: "internal error" } });
        else res.end();
      }
      return;
    }
    const provided = req.headers[TOKEN_HEADER];
    if (typeof provided !== "string" || !this.token || !safeEquals(provided, this.token)) {
      res.writeHead(401).end();
      req.resume();
      return;
    }
    const started = performance.now();
    res.once("close", () => {
      const took = performance.now() - started;
      if (took >= SLOW_REQUEST_MS) {
        logger.warn(
          `[squeak host] slow request ${req.method} ${(req.url ?? "").split("?")[0]} ${Math.round(took)} ms (status ${res.statusCode})`,
        );
      }
    });
    try {
      await this.route(req, res);
      // Whatever a write changed shows in the next directory, not 750 ms later.
      if ((req.method ?? "GET") !== "GET") this.invalidateWrites();
    } catch (error) {
      if ((req.method ?? "GET") !== "GET") this.invalidateWrites();
      if (res.headersSent) {
        res.end();
        return;
      }
      const status =
        error instanceof HttpError ||
        error instanceof HostError ||
        error instanceof GitActionError ||
        error instanceof PlannerError ||
        error instanceof PrefsError
          ? error.status
          : error instanceof WorkspaceError || error instanceof SettingsError
            ? 400
            : 500;
      // Fixed sentences for our own errors; nothing else leaks.
      if (status === 500) logHostError(`${req.method} ${req.url}`, error);
      const message =
        status === 500
          ? "Something went wrong in Squeak's session host. Send a message to carry on."
          : (error as Error).message;
      this.json(res, status, { error: message });
    }
  }

  /**
   * The pond directory (`flotilla/directory.ts`): the one list every surface draws. Native chats are placed here by
   * workspace; the daemon places the terminal and Claude/Codex sessions it alone sees, by folder.
   */
  private directoryLast: { at: number; gen: number; value: PondDirectory } | null = null;
  private directoryBuilding: { gen: number; promise: Promise<PondDirectory> } | null = null;
  private directoryGen = 0;
  /** Per-folder "can Ducks check their work" answers, rescanned at most once a minute. */
  private readonly checkWork = new CheckWorkCache();

  /**
   * How many other people are members of a pond, from the last directory snapshot (never waits: 0 until one exists,
   * and a rebuild starts). The Room's solo silence reads it.
   */
  pondMembers(projectId: string): number {
    const last = this.directoryLast;
    if (!last) {
      void this.rebuildDirectory().catch(() => undefined);
      return 0;
    }
    if (Date.now() - last.at >= DIRECTORY_TTL_MS) void this.rebuildDirectory().catch(() => undefined);
    return last.value.ponds.find((p) => p.id === projectId)?.members.length ?? 0;
  }

  private invalidateWrites(): void {
    this.invalidateDirectory();
    this.pondStreams.invalidate();
  }

  /** A write changed something: the next ask waits for a fresh build rather than serve the last one. */
  invalidateDirectory(): void {
    this.directoryGen += 1;
  }

  /**
   * Stale-while-revalidate. The build reads the pond records, and a shared pond's members come from the cloud (up to
   * the flotilla budget each), which took the route 0.9 s median and 8 s at worst. Warm, the last snapshot is served at
   * once and an older-than-TTL one is rebuilt in the background; only the first ask, or one after a write, waits.
   */
  directory(): Promise<PondDirectory> {
    const last = this.directoryLast;
    if (last && last.gen === this.directoryGen) {
      if (Date.now() - last.at >= DIRECTORY_TTL_MS) void this.rebuildDirectory().catch(() => undefined);
      return Promise.resolve(last.value);
    }
    return this.rebuildDirectory();
  }

  private rebuildDirectory(): Promise<PondDirectory> {
    const gen = this.directoryGen;
    if (this.directoryBuilding && this.directoryBuilding.gen === gen) return this.directoryBuilding.promise;
    const promise = this.buildDirectoryNow().then((value) => {
      // A build that started before a write must not stand in for one after it.
      if (!this.directoryLast || this.directoryLast.gen <= gen) this.directoryLast = { at: Date.now(), gen, value };
      return value;
    });
    const entry = { gen, promise };
    this.directoryBuilding = entry;
    const clear = () => {
      if (this.directoryBuilding === entry) this.directoryBuilding = null;
    };
    promise.then(clear, clear);
    return promise;
  }

  private async buildDirectoryNow(): Promise<PondDirectory> {
    const { store } = this.options;
    const projects = store.listProjects();
    const workspaces = projects.flatMap((p) => store.listWorkspaces(p.id));
    const records = (await this.options.flotilla?.records?.().catch(() => [])) ?? [];
    const order = this.prefs.getOrder();
    const nowMs = Date.now();
    const sessions: DirSession[] = store
      .listSessions()
      .filter((s) => !s.archivedAt)
      .map((s) => ({
        chat: classify(
          {
            status: s.status,
            errorSeenAt: s.errorSeenAt,
            updatedAt: s.updatedAt,
            // Same input as the row's own chatStatus (host.ts): Ducklings that keep the chat working.
            ducklingsRunning: this.options.host.helpersOf(s.id)?.keepWorking ? 1 : 0,
          },
          { nowMs },
        ),
        key: `squeak-native:${s.id}`,
        native: true,
        workspaceId: s.workspaceId,
        // A Main chat has no workspace: its folder is its project's root, so the root names the project.
        ...(s.workspaceId ? {} : { projectId: pondOf(store, s, { own: true })?.id ?? null }),
        cwd: s.cwd,
        lastActivityAt: s.updatedAt,
        state: isWaitingStatus(s.status)
          ? ("needs" as const)
          : isBusyStatus(s.status)
            ? ("working" as const)
            : ("other" as const),
      }));
    const built = buildDirectory({
      projects,
      workspaces,
      records,
      prefs: (id) => this.prefs.get(id),
      order: { mode: order.mode === "manual" ? "manual" : "newest", ids: order.order },
      sessions,
      checkWork: (project) => {
        // The Pond's own run script is read every time (sqlite); conductor.json only when the folder is rescanned.
        return this.checkWork.get(
          project.rootPath,
          store.getProjectSettings(project.id).runScript,
          () => readConductorJson(project.rootPath).run,
        );
      },
      ducks: (id) =>
        this.room
          .listDucks(id)
          .map((d) => ({ open: d.open, working: d.activity === "working", needsYou: d.activity === "needsYou" })),
    });
    return { ...built, pondOwnThreads: flag("pondOwnThreads"), ducksOwnBranch: flag("ducksOwnBranch") };
  }

  /** A project is not removed from under a chat that works or waits on the person. */
  private refuseWhileBusy(projectId: string): void {
    const busy = this.options.store.busySessionsOfProject(projectId);
    if (busy.length > 0)
      throw new HttpError(
        409,
        `${busy.length === 1 ? "A chat is" : `${busy.length} chats are`} still working or waiting on you here. Finish or stop ${busy.length === 1 ? "it" : "them"} first.`,
      );
  }

  /**
   * "Remove from Squeak": the project and its workspace rows go, its local Pond with it, chats keep their history, no file
   * or git is touched. Also what a local Pond's Delete runs (PondEnding). Throws a 409 sentence while a chat is busy.
   */
  removeProject(projectId: string): void {
    this.refuseWhileBusy(projectId);
    this.options.store.removeProject(projectId);
    this.options.flotilla?.projectRemoved?.(projectId);
    this.prefs.forget(projectId);
  }

  /** What the sidebar keeps for a project: hidden, labels, and the Squeak icon's URL and time when it has one. */
  private prefsView(key: string): Record<string, unknown> {
    const p = this.prefs;
    const at = p.iconUpdatedAt(key);
    return {
      ...p.get(key),
      ...(at === null ? {} : { iconUrl: `/native/projects/${encodeURIComponent(key)}/icon`, iconUpdatedAt: at }),
    };
  }

  private json(res: http.ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  }

  /** The skills and commands on disk for a folder, plus each plugin's and Squeak's own (shared by both `/` routes). */
  private diskSlashEntries(cwd: string | null): ReturnType<typeof discoverSlashEntries> {
    const plugin = squeakPluginPath();
    return discoverSlashEntries({
      cwd,
      ...(this.options.commandsHome ? { home: this.options.commandsHome } : {}),
      extraPlugins: plugin ? [plugin] : [],
    });
  }

  private async body(req: http.IncomingMessage, maxBytes = MAX_BODY): Promise<Record<string, unknown>> {
    if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) {
      throw new HttpError(415, "JSON only");
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > maxBytes) throw new HttpError(413, "body too large");
      chunks.push(chunk as Buffer);
    }
    let parsed: unknown;
    try {
      parsed = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    } catch {
      throw new HttpError(400, "bad JSON");
    }
    if (!isRecord(parsed)) throw new HttpError(400, "expected a JSON object");
    return parsed;
  }

  private async route(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const { host, store, workspaces } = this.options;
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const parts = url.pathname.split("/").filter(Boolean);
    const method = req.method ?? "GET";
    if (parts[0] !== "native") throw new HttpError(404, "not found");
    const [, area, id, sub] = parts;
    if (await this.native.dispatch(req, res)) return;

    // The Duckling stop is a route (POST); every other method on its path is this sentence.
    if (area === "sessions" && id && sub === "ducklings" && parts.length === 6 && parts[5] === "stop") {
      throw new HttpError(405, "POST only");
    }
    // Forms of a moved Duck-list route no route serves still meet its guard first (404 for an unknown project).
    if (area === "projects" && id && sub === "ducks" && parts.length === 4 && !store.getProject(id)) {
      throw new HttpError(404, "no such project");
    }
    if (area === "sessions" && id && sub === "interrupt" && method === "POST") {
      // The Stop button is the Owner's: the Task it leaves held says who stopped it.
      await host.interrupt(id, { by: this.room.ownerName() });
      return this.json(res, 200, { ok: true });
    }
    if (area === "sessions" && id && sub === "mode" && method === "POST") {
      const mode = str((await this.body(req)).permissionMode);
      if (!mode) throw new HttpError(400, "permissionMode is required");
      await host.setMode(id, mode);
      return this.json(res, 200, { ok: true });
    }
    // Forms of a moved chat-comments route no route serves still meet its guard first (404 for an unknown chat).
    if (area === "sessions" && id && sub === "comments" && !store.getSession(id)) {
      throw new HttpError(404, "no such session");
    }
    if (area === "sessions" && id && sub === "stream" && method === "GET") {
      const tl = url.searchParams.get("tl");
      return this.stream(
        req,
        res,
        id,
        Number(url.searchParams.get("after") ?? 0) || 0,
        tl === null ? null : Number(tl) || 0,
      );
    }
    if (area === "projects" && id && id !== "clone" && (sub === "prefs" || sub === "icon") && parts.length === 4) {
      const { prefs } = this;
      if (!prefs) throw new HttpError(404, "not found");
      const key = decodeKey(id);
      if (key.length > 300) throw new HttpError(400, "bad project key");
      if (sub === "icon" && method === "GET") {
        const png = prefs.iconPng(key);
        if (!png) throw new HttpError(404, "no icon");
        res.writeHead(200, { "content-type": "image/png", "content-length": png.length }).end(png);
        return;
      }
      if (sub === "icon" && method === "PUT") {
        const type = req.headers["content-type"] ?? "";
        if (/^application\/json\b/i.test(type)) {
          const icon = (await this.body(req)).icon;
          if (typeof icon !== "string") throw new HttpError(400, "icon must be a data URI");
          await prefs.setIcon(key, icon);
        } else if (/^image\/(png|jpeg)\b/i.test(type)) {
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const chunk of req) {
            size += (chunk as Buffer).length;
            if (size > MAX_ICON_BYTES) throw new HttpError(413, "icon is over 512 KB");
            chunks.push(chunk as Buffer);
          }
          await prefs.setIcon(key, Buffer.concat(chunks));
        } else throw new HttpError(415, "JSON { icon } or image/png or image/jpeg");
        return this.json(res, 200, this.prefsView(key));
      }
    }
    if (area === "projects" && id && sub === "room" && parts[4] === "attachments" && parts.length === 6) {
      if (method !== "GET") throw new HttpError(404, "not found");
      if (!store.getProject(id)) throw new HttpError(404, "no such project");
      const found = this.room.attachments.read(id, decodeURIComponent(parts[5]!));
      if (!found) throw new HttpError(404, "no such attachment");
      // Never let a stored file be taken for a page: pictures render, everything else downloads.
      res
        .writeHead(200, {
          "content-type": found.row.mime,
          "content-length": found.bytes.length,
          "cache-control": "private, max-age=3600",
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; sandbox",
          ...(found.row.kind === "file"
            ? { "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(found.row.name)}` }
            : {}),
        })
        .end(found.bytes);
      return;
    }
    // Forms of a moved Task route no route serves still meet its guard first (404 for an unknown project).
    if (area === "projects" && id && sub === "room" && parts[4] === "tasks" && parts.length === 6) {
      if (!store.getProject(id)) throw new HttpError(404, "no such project");
    }
    // Room: the page and the post are routes; the live stream is here, and so is the guard (404 for an unknown project)
    // that every other form of a Room path met first (a moved Task or moments route under another method, odd segments).
    if (area === "projects" && id && sub === "room" && (parts.length === 4 || parts.length === 5)) {
      if (!store.getProject(id)) throw new HttpError(404, "no such project");
      if (parts.length === 5) {
        if (parts[4] !== "stream" || method !== "GET") throw new HttpError(404, "not found");
        return this.roomStream(req, res, id);
      }
    }
    if (area === "show-requests" && id === "stream" && parts.length === 3 && method === "GET") {
      return this.showStream(req, res);
    }
    if (area === "repo-events" && id === "stream" && parts.length === 3 && method === "GET") {
      return this.repoEventsStream(req, res);
    }
    if (
      area === "projects" &&
      id &&
      sub === "artifacts" &&
      parts[4] === "stream" &&
      parts.length === 5 &&
      method === "GET"
    ) {
      if (!store.getProject(id)) throw new HttpError(404, "no such project");
      return this.artifactsStream(req, res, id);
    }
    // Forms of a moved Notebook or canvas-list route (another method) still meet its guard first (404 for an unknown project).
    if (area === "projects" && id && (sub === "notebook" || sub === "canvases") && parts.length === 4) {
      if (!store.getProject(id)) throw new HttpError(404, "no such project");
    }
    if (area === "canvases" && id === "stream" && parts.length === 3 && method === "GET") {
      const dir = this.canvasDir(url.searchParams.get("path"));
      return this.canvasStream(req, res, dir);
    }
    if (area === "projects" && id && sub === "workspaces" && method === "GET") {
      // Archiving a gone stream happens in the background: the list never waits on a slow `git` start.
      void this.options.workspaces.reconcileGoneAsync(id).catch(() => undefined);
      const rows = store.listWorkspaces(id);
      const states = await Promise.all(rows.map((w) => this.options.workspaces.streamGitSoon(w)));
      return this.json(res, 200, {
        workspaces: rows.map((w, i) => (states[i] === "branch-deleted" ? { ...w, branchDeleted: true } : w)),
      });
    }
    if (area === "projects" && id && sub === "workspaces" && method === "POST") {
      // A body is optional: none (or no `from`) is the usual new branch from the default.
      const hasBody = Number(req.headers["content-length"] ?? 0) > 0 || req.headers["transfer-encoding"] !== undefined;
      const body = hasBody ? await this.body(req) : {};
      const { from } = body;
      const branch = optionalBranch(body.branch);
      const title = optionalTitle(body.name);
      if (from === undefined || from === null)
        return this.json(res, 201, { workspace: workspaces.createWorkspace(id, undefined, undefined, branch, title) });
      return this.json(
        res,
        201,
        await this.sources.create(id, readSource(from), {
          ...(branch ? { branch } : {}),
          ...(title ? { title } : {}),
        }),
      );
    }
    // Forms of a moved settings or Stream route (another method, odd segments) still meet its guard first.
    if (area === "projects" && id && sub === "settings" && parts.length === 4) {
      if (!store.getProject(id)) throw new HttpError(404, "no such project");
    }
    if (area === "workspaces" && id) {
      if (!store.getWorkspace(id)) throw new HttpError(404, "no such stream");
    }
    // Ponds (Flotilla): the mount exists unless SQUEAK_FLOTILLA=off; then these paths are unknown routes.
    const mount = this.options.flotilla;
    if (mount && parts[1] === "ponds") {
      const handled = await mount.handle({
        req,
        res,
        method,
        parts: parts.slice(1),
        url,
        body: () => this.body(req),
        json: (status, body) => this.json(res, status, body),
      });
      if (handled) return;
    }
    throw new HttpError(404, "not found");
  }

  private async createSession(b: Record<string, unknown>) {
    const agent = b.agent;
    if (agent !== "claude" && agent !== "codex") throw new HttpError(400, "agent must be claude or codex");
    const model = str(b.model);
    if (!model) throw new HttpError(400, "model is required");
    // Split the work (Claude only): the brief goes in front of the first message for the agent; the chat shows what was typed.
    let agentPrefix: string | undefined;
    if (b.split !== undefined && b.split !== null) {
      if (agent !== "claude") throw new HttpError(400, "Only a Claude chat can hand work to other models.");
      if (!str(b.text)) throw new HttpError(400, "split needs a first message");
      const checked = checkWorkSplit("claude", b.split);
      if (!checked.ok) throw new HttpError(400, checked.reason);
      agentPrefix = splitBrief(checked.split) ?? undefined;
    }
    try {
      return await this.starter.fromRequest(b, { agent, model, ...(agentPrefix ? { agentPrefix } : {}) });
    } catch (error) {
      if (error instanceof PlacementError) throw new HttpError(error.status, error.message);
      throw error;
    }
  }

  /** Every folder of every pond (Main and working copies): the places a canvas may live. */
  private canvasRoots(): string[] {
    return this.options.store
      .listProjects()
      .flatMap((p) => this.artifacts.folders(p.id, p.rootPath).map((f) => f.root));
  }

  /** A pond's canvases from Main and every duck's working copy, newest first. */
  private canvasesOf(projectId: string): CanvasSummary[] {
    const project = this.options.store.getProject(projectId);
    if (!project) return [];
    const seen = new Set<string>();
    const out: CanvasSummary[] = [];
    for (const f of this.artifacts.folders(projectId, project.rootPath)) {
      for (const c of listCanvasesIn(f.root, f)) {
        if (seen.has(c.path)) continue;
        seen.add(c.path);
        out.push(c);
      }
    }
    return out.sort((a, b) => b.modifiedAt - a.modifiedAt || a.path.localeCompare(b.path));
  }

  private canvasDir(candidate: string | null): string {
    if (!candidate) throw new HttpError(400, "path is required");
    try {
      return resolveCanvasDir(candidate, this.canvasRoots());
    } catch (err) {
      if (err instanceof CanvasError) throw new HttpError(404, err.message);
      throw err;
    }
  }

  /** `event: hello`, then `event: changed` whenever a file in the canvas folder changes (debounced 300 ms); a ping every 25 s. */
  private canvasStream(req: http.IncomingMessage, res: http.ServerResponse, dir: string): void {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
    const stop = this.canvasWatcher.subscribe(dir, () => res.write(`event: changed\ndata: {}\n\n`));
    res.write(`event: hello\ndata: {}\n\n`);
    const beat = setInterval(() => res.write(": ping\n\n"), this.options.heartbeatMs ?? 25_000);
    beat.unref();
    req.on("close", () => {
      clearInterval(beat);
      stop();
    });
  }

  /** `event: hello`, then `event: open` for each file a duck showed (the window opens it and acks); a ping every 25 s. */
  private showStream(req: http.IncomingMessage, res: http.ServerResponse): void {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
    const onOpen = (r: unknown): void => {
      res.write(`event: open\ndata: ${JSON.stringify(r)}\n\n`);
    };
    this.showRelay.on("open", onOpen);
    this.showRelay.setListening(true);
    res.write(`event: hello\ndata: {}\n\n`);
    const beat = setInterval(() => res.write(": ping\n\n"), this.options.heartbeatMs ?? 25_000);
    beat.unref();
    req.on("close", () => {
      clearInterval(beat);
      this.showRelay.off("open", onOpen);
      this.showRelay.setListening(false);
    });
  }

  /**
   * `event: hello`, then `event: repo` (`{ projectId, workspaceId? }`) whenever git's answer about a folder may have
   * changed: a commit, checkout, stage or fetch, or an edit or command the host saw a Duck make there. The Mac asks
   * `git` and `changes` again only then (plus a slow fallback); a read after an unchanged state costs no git process.
   * A ping every 25 s.
   */
  private repoEventsStream(req: http.IncomingMessage, res: http.ServerResponse): void {
    const { store, host } = this.options;
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
    const onChange = ({ dir }: RepoChange): void => {
      const ws = store.workspaceByPath(dir);
      const projectId = ws?.projectId ?? store.getProjectByRoot(dir)?.id;
      if (!projectId) return;
      res.write(`event: repo\ndata: ${JSON.stringify({ projectId, ...(ws ? { workspaceId: ws.id } : {}) })}\n\n`);
    };
    host.repoStates.on("change", onChange);
    // Always-on, so it also carries the Mac's sidebar state (additive: a Mac that reads only `repo` ignores both):
    // `attention` for every Pond and thread whenever its view changes, and one `snapshot` after hello.
    const unwatchAttention = this.attention.watch((scope, v) => {
      res.write(`event: attention\ndata: ${JSON.stringify({ scope, ...v })}\n\n`);
    });
    res.write(`event: hello\ndata: {}\n\n`);
    res.write(`event: snapshot\ndata: ${JSON.stringify(this.workSnapshot())}\n\n`);
    const beat = setInterval(() => res.write(": ping\n\n"), this.options.heartbeatMs ?? 25_000);
    beat.unref();
    req.on("close", () => {
      clearInterval(beat);
      unwatchAttention();
      host.repoStates.off("change", onChange);
    });
  }

  /**
   * The always-on stream's first state: every Pond's work (what `work.read({pond})` gives) and attention views (the Pond
   * and each of its Ducks' threads). Chosen over a route so the Mac holds one source: the same stream then carries the
   * changes, and a reconnect re-sends it.
   */
  private workSnapshot(): {
    ponds: { id: string; work: { tasks: unknown[]; ducks: unknown[] }; attention: Record<string, unknown> }[];
  } {
    const { work, store } = this.options;
    return {
      ponds: store.listProjects().map((p) => {
        const w = work?.read?.({ pond: p.id }) ?? { tasks: [], ducks: [] };
        const scopes = [`pond:${p.id}`, ...w.ducks.map((d) => `thread:${d.id}`)] as Scope[];
        return { id: p.id, work: w, attention: this.attention.read([...new Set(scopes)]) };
      }),
    };
  }

  /** `event: hello`, then `event: artifacts` whenever a duck shows a file or the pond's folders change; a ping every 25 s. */
  private artifactsStream(req: http.IncomingMessage, res: http.ServerResponse, projectId: string): void {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
    const onChanged = (id: string): void => {
      if (id === projectId) res.write(`event: artifacts\ndata: {}\n\n`);
    };
    this.artifacts.on("changed", onChanged);
    this.artifacts.touch(projectId);
    res.write(`event: hello\ndata: {}\n\n`);
    const beat = setInterval(() => {
      this.artifacts.keepAlive(projectId);
      res.write(": ping\n\n");
    }, this.options.heartbeatMs ?? 25_000);
    beat.unref();
    req.on("close", () => {
      clearInterval(beat);
      this.artifacts.off("changed", onChanged);
    });
  }

  /** `event: hello` with the newest seq, then `event: post` for each new post and `event: turn` for a turn's upsert; a comment heartbeat every 25 s. */
  private roomStream(req: http.IncomingMessage, res: http.ServerResponse, projectId: string): void {
    const { room } = this;
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-store",
      connection: "keep-alive",
    });
    const onPost = (row: RoomPostRow): void => {
      if (row.projectId !== projectId) return;
      // Only what a person would read goes out as a feed row (`RoomView.shows`).
      // 19.5 (flag `roomPostThreads`): a post in a thread also goes out (the Mac keeps threads out of the main feed).
      if (!this.view.shows(row)) return;
      res.write(`id: ${row.seq}\nevent: post\ndata: ${JSON.stringify(room.toPosts(projectId, [row])[0])}\n\n`);
    };
    const onTurn = (f: { projectId: string; turn: unknown }): void => {
      if (f.projectId !== projectId) return;
      res.write(`event: turn\ndata: ${JSON.stringify(f.turn)}\n\n`);
    };
    const onThread = (f: { projectId: string; thread: unknown }): void => {
      if (f.projectId !== projectId) return;
      res.write(`event: thread\ndata: ${JSON.stringify(f.thread)}\n\n`);
    };
    const onTask = (f: { projectId: string; task: RoomTask }): void => {
      if (f.projectId !== projectId) return;
      res.write(`event: task\ndata: ${JSON.stringify(f.task)}\n\n`);
    };
    // Subscribe first, then say hello: a post in between shows up after the hello's seq, never lost.
    room.on("post", onPost);
    // A Duck-to-Duck post whose summary was written after it landed: the same event again, the Mac replaces the row.
    room.on("post-updated", onPost);
    room.on("turn", onTurn);
    room.on("thread", onThread);
    this.tasks.on("task", onTask);
    room.streamOpened(projectId);
    // The Mac's connection (its own id, `x-squeak-conn` or `?conn=`): while any stream carries it, what it reported on screen
    // stands; when the last one closes, nothing is on screen. A live `attention` frame follows every scope's change.
    const connHeader = req.headers[CONN_HEADER];
    const conn =
      (typeof connHeader === "string" ? connHeader.trim() : "") ||
      new URL(req.url ?? "/", "http://127.0.0.1").searchParams.get("conn")?.trim() ||
      "";
    const releaseConn = conn && conn.length <= 100 ? this.attention.connect(conn) : null;
    const unwatchAttention = this.attention.watch((scope, v) => {
      res.write(`event: attention\ndata: ${JSON.stringify({ scope, ...v })}\n\n`);
    });
    // One `work` frame per Task or Duck change in this Pond: the view as WorkState reads it now (the old `task` and `thread`
    // frames stay beside it until the Mac that reads `work` has shipped).
    const work = this.options.work;
    const unwatchWork = work?.watch((c) => {
      if (c.pond !== projectId) return;
      const view = c.kind === "task" ? work.task(c.id) : work.duck(c.id);
      if (view) res.write(`event: work\ndata: ${JSON.stringify({ kind: c.kind, id: c.id, view })}\n\n`);
    });
    res.write(`event: hello\ndata: ${JSON.stringify({ latestSeq: this.options.store.latestRoomSeq(projectId) })}\n\n`);
    const beat = setInterval(() => {
      room.markViewed(projectId);
      res.write(": ping\n\n");
    }, this.options.heartbeatMs ?? 25_000);
    beat.unref();
    req.on("close", () => {
      clearInterval(beat);
      room.off("post", onPost);
      room.off("post-updated", onPost);
      room.off("turn", onTurn);
      room.off("thread", onThread);
      this.tasks.off("task", onTask);
      unwatchAttention();
      unwatchWork?.();
      releaseConn?.();
      room.streamClosed(projectId);
    });
  }

  /** Replays from `after`, then goes live. Synchronous replay then subscribe: nothing can land between. */
  private stream(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    id: string,
    after: number,
    timelineAfter: number | null,
  ): void {
    const { host, store } = this.options;
    const session = store.getSession(id);
    if (!session) throw new HttpError(404, "no such session");
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-store",
      connection: "keep-alive",
    });
    const send = (event: string, data: unknown, seq?: number): void => {
      res.write(`${seq !== undefined ? `id: ${seq}\n` : ""}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    if (after > store.lastSeq(id) || after < session.prunedThrough) {
      send("reset", { lastSeq: store.lastSeq(id), prunedThrough: session.prunedThrough });
      after = 0;
    }
    for (;;) {
      const page = store.messagesAfter(id, after, 500);
      for (const m of page) send("message", m, m.seq);
      if (page.length < 500) break;
      after = page[page.length - 1]!.seq;
    }
    const now = host.get(id);
    send("status", {
      status: store.getSession(id)!.status,
      ...(now?.background ? { background: now.background } : {}),
      ...(now?.ducklings ? { ducklings: now.ducklings } : {}),
      ...(now?.context ? { context: now.context } : {}),
    });
    for (const r of store.openRequests(id)) send("request", r);
    // A reader that asks for the timeline (`tl=<last seq it holds>`) gets every event after that, then live ones.
    if (timelineAfter !== null) {
      let cursor = timelineAfter;
      for (;;) {
        const page = host.timelinePage(id, { since: cursor, limit: 1000 });
        for (const e of page.events) send("timeline", e, e.seq);
        if (page.events.length < 1000) break;
        cursor = page.events[page.events.length - 1]!.seq;
      }
    }

    const onEvent = (e: HostEvent): void => {
      if (e.sessionId !== id) return;
      if (e.type === "timeline") {
        if (timelineAfter !== null) send("timeline", e.event, "seq" in e.event ? e.event.seq : undefined);
        return;
      }
      if (e.type === "message") send("message", { ...e, type: undefined }, e.seq);
      else if (e.type === "delta") send("delta", e.payload);
      else if (e.type === "status")
        send("status", {
          status: e.status,
          ...(e.background ? { background: e.background } : {}),
          ...(e.ducklings ? { ducklings: e.ducklings } : {}),
          ...(e.context ? { context: e.context } : {}),
        });
      else if (e.type === "request") send("request", e.request);
      else if (e.type === "request-resolved") send("request-resolved", { requestId: e.requestId });
      else if (e.type === "pending") {
        send("pending", { op: e.op, id: e.id, item: e.item, consumed: e.consumed, seq: e.seq });
      } else if (e.type === "title") send("title", { title: e.title });
      else if (e.type === "archived") send("archived", { archived: e.archived, archivedAt: e.archivedAt });
      else if (e.type === "mode") return;
      else send("queue", {});
    };
    host.on("event", onEvent);
    // The chat's Duck and the Task it holds, as WorkState reads them: one `work` frame now and one per change (the Room
    // stream's frame, scoped to this chat). The status/request frames stay beside it for the Mac that has not shipped.
    const work = this.options.work;
    const duckId = store.duckBySession(id)?.id;
    const sendWork = (kind: "duck" | "task", wid: string): void => {
      const view = kind === "task" ? work?.task(wid) : work?.duck(wid);
      if (view) send("work", { kind, id: wid, view });
    };
    if (work && duckId) {
      sendWork("duck", duckId);
      const held = work.duck(duckId)?.taskId;
      if (held) sendWork("task", held);
    }
    const unwatchWork = work?.watch((c) => {
      if (c.kind === "duck") {
        if (c.id === duckId) sendWork("duck", c.id);
      } else if (work.task(c.id)?.sessionId === id) sendWork("task", c.id);
    });
    const beat = setInterval(() => res.write(": ping\n\n"), this.options.heartbeatMs ?? 15_000);
    beat.unref();
    req.on("close", () => {
      clearInterval(beat);
      host.off("event", onEvent);
      unwatchWork?.();
    });
  }
}
