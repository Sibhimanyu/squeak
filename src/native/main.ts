import { initFlags } from "../squeak/flags.js";
import path from "node:path";

import { reapOrphanedAgents, setAgentLedger } from "./agent-procs.js";

import { defaultHookInstallPaths } from "../fleet/hook-install.js";
import { AgentSettings } from "./agent-settings.js";
import { Artifacts } from "./artifacts.js";
import { NotificationChoicesStore, noticeWanted } from "./notification-choices.js";
import { ProjectPrefs } from "./project-prefs.js";
import { logger } from "../utils/logger.js";
import { SessionHost } from "./host.js";
import { startSystemProxy } from "../squeak/system-proxy.js";
import { adoptLoginShellPath } from "./shell-env.js";
import { DEFAULT_HOST_PORT, mcpEndpointAt, NativeServer } from "./server.js";
import { NativeStore } from "./store.js";
import { PondStreams } from "./pond-streams.js";
import { PondStreamsSnapshot } from "./pond-streams-snapshot.js";
import { SetUpCopies } from "./set-up-copies.js";
import { WorkspaceManager } from "./workspaces.js";
import { createFlotilla, flotillaEnabled, type Flotilla } from "../flotilla/index.js";
import { agentSdkPresent, prefetchAgentSdk } from "./agent-sdk.js";
import type { AgentTools } from "./agent-tools.js";
import { attachSqueakPosts, Room } from "./room.js";
import { MemoryLessons } from "./memory-lessons.js";
import { PondNotebook } from "./pond-notebook.js";
import { PondBoard } from "./pond-board.js";
import { PondFiles } from "./pond-files.js";
import { ShowRelay } from "./show-relay.js";
import { HandoverNote } from "./handover-note.js";
import { RoomTasks } from "./room-tasks.js";
import { RoomView } from "./room-view.js";
import { startWorkUnits } from "./work-units.js";
import { RoomTrace } from "./room-trace.js";
import { defaultTitleCall, type TitleModelCall } from "./auto-title.js";
import { haikuDecider } from "./decider.js";
import {
  createDecider,
  createFinishWriters,
  createSummaryWriters,
  deciderHelperDirs,
  onDeviceTitleCall,
  resolveDeciderHelper,
} from "./on-device.js";
import { splitterOver } from "./task-split.js";
import { haikuFinishWriter } from "./room-finish.js";
import { backfillSummaries, haikuSummaryWriter } from "./room-handoff-summary.js";
import { RoomSummariser } from "./room-summary.js";
import { Placement } from "./placement.js";
import { ChatStarter } from "./chat-starter.js";
import { createSharedTools } from "./shared-tools.js";
import { startTaskFolderSweep, TaskFolders } from "./room-task-folder.js";
import { WorkspaceSources } from "./workspace-sources.js";
import { startLoopMonitor } from "./loop-monitor.js";

/** `squeak host`: Squeak's own session host. `native.db` (not `squeak.db`, which the daemon's bridge already owns). */
/** The host is its own process: it must read `<supportDir>/flags.json` itself, as the daemon's config load does, or a
 * flag set in the file (not the environment) is on in the daemon and off in the host. */
export function initHostFlags(supportDir: string): void {
  initFlags(supportDir);
}

export async function runHost(supportDir: string): Promise<void> {
  initHostFlags(supportDir);
  // Before anything starts an agent or a script: they inherit this PATH.
  logger.info("squeak host PATH", { from: adoptLoginShellPath() });
  startSystemProxy();
  // A host that died hard leaves its `claude`/`codex` children running: end them before starting our own.
  const agentLedger = path.join(supportDir, "host-agents.json");
  try {
    const reaped = await reapOrphanedAgents(agentLedger);
    if (reaped.length) logger.warn("squeak host reaped orphaned agent processes", { pids: reaped });
  } catch (error) {
    logger.warn("squeak host could not reap orphaned agents", { error: String(error) });
  }
  setAgentLedger(agentLedger);
  void new ProjectPrefs(supportDir).migrateIcons().catch(() => undefined);
  const store = new NativeStore(path.join(supportDir, "native.db"));
  // Late-bound: the server (and so the tools' address) exists only after the host.
  let server: NativeServer | null = null;
  const port = Number.parseInt(process.env.SQUEAK_HOST_PORT ?? "", 10) || DEFAULT_HOST_PORT;
  const hostTokenPath = defaultHookInstallPaths(supportDir).tokenPath;
  // Late-bound like the server: ponds exist only after the host.
  let flotilla: Flotilla | null = null;
  const host = new SessionHost({
    store,
    // Before the server exists (host.start() restarts queued turns) the address is still known: never run without tools.
    mcpFor: (id) => server?.mcpEndpoint(id) ?? mcpEndpointAt(hostTokenPath, port, id),
    claudeAiConnectors: () => new AgentSettings(supportDir).get().claudeAiConnectors,
    ownerName: () => flotilla?.service?.identity.name ?? null,
    onStopped: (id, by) => tasks.noteStopped(id, by),
    titleCall: onDeviceTitleCall({
      setting: () => new AgentSettings(supportDir).get().deciderModel,
      helper: () => resolveDeciderHelper({ dirs: deciderHelperDirs(supportDir) }),
      fallback: defaultTitleCall(),
    }),
  });
  let titleCall: TitleModelCall | null = null;
  const agentSettings = new AgentSettings(supportDir);
  // A Duck-to-Duck message its sender gave no summary for gets one written: on-device, else Haiku.
  const summaryWriters = createSummaryWriters({
    setting: () => agentSettings.get().deciderModel,
    helper: () => resolveDeciderHelper({ dirs: deciderHelperDirs(supportDir) }),
    haiku: haikuSummaryWriter(() => (titleCall ??= defaultTitleCall())),
  });
  const room = new Room({
    store,
    summaryWriters,
    ownerName: () => flotilla?.service?.identity.name ?? null,
    standing: (projectId, authorId) => flotilla?.service?.authorStanding(projectId, authorId),
    attachmentsDir: path.join(supportDir, "room-attachments"),
    mentionsWanted: () => {
      const active = new NotificationChoicesStore(supportDir).active();
      return !active || noticeWanted(active, "mention");
    },
    members: (id) => server?.pondMembers(id) ?? 0,
    streamOf: (session) => server?.postStreamOf(session) ?? null,
    helpers: (id) => host.helpersOf(id),
    accessRequests: (projectId) => flotilla?.service?.ownerRequests(projectId) ?? [],
    deliver: (id, text, o) =>
      host.send(id, text, {
        room: true,
        mode: "steer",
        ...(o?.fromRoom ? { fromRoom: o.fromRoom } : {}),
        ...(o?.author ? { author: o.author } : {}),
        ...(o?.onSteered ? { onSteered: o.onSteered } : {}),
      }),
  });
  attachSqueakPosts(host, store, room);
  try {
    store.dropSqueakTurnPosts();
  } catch {
    /* only tidying old noise */
  }
  new RoomSummariser({ host, store, room }).start();
  const workspaces = new WorkspaceManager({ store, setUpCopies: new SetUpCopies(supportDir) });
  // One place starts every chat: the tasks, the agent tools, the Planner and the routes all go through the starter.
  const sources = new WorkspaceSources({ store, workspaces });
  const placement = new Placement({ store, workspaces, sources });
  const starter = new ChatStarter({ store, host, workspaces, placement, room, supportDir });
  // Routing a new Task: this Mac's own models by default (the bundled squeak-decider helper), Haiku by the setting or
  // whenever the helper cannot answer. The setting is read on every Task, so a change needs no restart.
  const decider = createDecider({
    setting: () => agentSettings.get().deciderModel,
    helper: () => resolveDeciderHelper({ dirs: deciderHelperDirs(supportDir) }),
    haiku: haikuDecider(() => (titleCall ??= defaultTitleCall())),
    onModelError: (error) => logger.warn("decider model failed", { error: String(error) }),
  });
  const notebook = new PondNotebook(store);
  // One artifact list and one open-in-app relay: the server routes and the agent tools (`show`) share them.
  const artifacts = new Artifacts({ store });
  const showRelay = new ShowRelay();
  const taskFolders = new TaskFolders(supportDir);
  // The Board (spec 30): what each Duck is on and where, written from facts and `set_scope`; the decider and the briefings read it.
  const pondFiles = new PondFiles(store);
  const board: PondBoard = new PondBoard({
    store,
    room,
    workingTaskId: (sessionId) => tasks.workingTaskOf(sessionId)?.task.id ?? null,
    isPrivate: (projectId, sessionId) => flotilla?.service?.isPrivateDuck(projectId, sessionId) ?? false,
    files: pondFiles,
  });
  // The same model ports word the Room's finish lines and its Milestone cards (on-device, else Haiku).
  const finishWriters = createFinishWriters({
    setting: () => agentSettings.get().deciderModel,
    helper: () => resolveDeciderHelper({ dirs: deciderHelperDirs(supportDir) }),
    haiku: haikuFinishWriter(() => (titleCall ??= defaultTitleCall())),
  });
  const tasks = new RoomTasks({
    isPrivate: (sessionId, projectId) => flotilla?.service?.isPrivateDuck(projectId, sessionId) ?? false,
    store,
    room,
    send: (id, text, o) =>
      host.send(id, text, {
        room: true,
        ...(o?.fromRoom ? { fromRoom: o.fromRoom } : {}),
        ...(o?.author ? { author: o.author } : {}),
      }),
    newThread: (projectId, text, title, attach) => starter.taskThread(projectId, text, title, attach),
    notebook: (projectId) => notebook.forBriefing(projectId),
    board,
    files: pondFiles,
    folders: taskFolders,
    interrupt: (id) => host.interrupt(id),
    start: (spec) => starter.startDuck(spec),
    setMode: (id, mode) => host.setMode(id, mode),
    roles: (projectId) => starter.roles(projectId).roles,
    newBranch: (projectId, text) => starter.newBranch(projectId, text),
    checkBranch: (projectId, branch) => starter.checkBranch(projectId, branch),
    decider,
    // Spec 30: a plan-first Task may be split once, on this Mac's own model, else Haiku (the same call as chat titles).
    splitter: splitterOver(() =>
      onDeviceTitleCall({
        setting: () => agentSettings.get().deciderModel,
        helper: () => resolveDeciderHelper({ dirs: deciderHelperDirs(supportDir) }),
        fallback: (titleCall ??= defaultTitleCall()),
      }),
    ),
    onTaskDone: (id) => host.titleTaskDone(id),
    // A Duck that finishes a Task without posting gets its Room message written: on-device, else Haiku.
    finishWriters,
    contextPercent: (s) => host.contextOf(s)?.percent ?? null,
    // The server (and its git) is built after the Tasks it serves, so the cards read these lazily (a true cycle).
    pullRequest: (sessionId) => server?.cardPullRequest(sessionId) ?? null,
    decisionPorts: () => server?.decisionPorts() ?? {},
    beforeHandOff: (sessionId) => {
      handover.write(sessionId, "handoff");
      lessons.write(sessionId);
    },
  });
  tasks.attach(host);
  // A Duck's room posts about its work become work cards; the legacy migrations still owed run now (once each).
  startWorkUnits({ store, room, tasks });
  // What is in a Room: the page, the moments, the away list, the live push and the Member publish all read this.
  const view = new RoomView({ store, room, tasks });
  // 19.16b (flag `taskFolder`): folders of Tasks done or dropped over 30 days ago go, at start and then daily.
  const stopFolderSweep = startTaskFolderSweep(taskFolders, (id) => tasks.get(id)?.task ?? null);
  // 21.16 (flag `handoverNote`): before a chat compacts or a Duck hands its Task on, a short note goes into the Task's thread.
  const handover = new HandoverNote({
    store,
    room,
    threadOf: (sessionId) => tasks.currentFor(sessionId)?.messageId ?? null,
  });
  handover.attach(host);
  // 21.18 (same flag): at those two points a Duck also saves up to two lasting lessons to Memory, as `remember` would.
  const lessons = new MemoryLessons({ store, room, notebook, workingTaskOf: (id) => tasks.workingTaskOf(id) });
  lessons.attach(host);
  // The Milestone card (spec 29). A private Duck leaves nothing: the Pond's private flag lives in Flotilla, reached through this one question.
  new RoomTrace({
    store,
    room,
    isPrivate: (sessionId, projectId) => flotilla?.service?.isPrivateDuck(projectId, sessionId) ?? false,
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
  host.start();
  // One-time, capped, in the background: old Duck-to-Duck posts get a summary line (resumes at the next start if capped).
  setTimeout(() => {
    void backfillSummaries({
      store,
      writers: summaryWriters,
      onWritten: (row) => room.emit("post-updated", row),
      onError: (error) => logger.warn("hand-off summary backfill model failed", { error: String(error) }),
    }).catch((error) => logger.warn("hand-off summary backfill failed", { error: String(error) }));
  }, 30_000).unref();
  // One-time, resumable: old screenshots and huge tool outputs leave the rows (a backup first, 40 ms slices).
  if (process.env.SQUEAK_NATIVE_COMPACT !== "off") {
    setTimeout(() => {
      void store
        .runCompaction({
          dbPath: path.join(supportDir, "native.db"),
          supportDir,
          busy: () => store.listSessions().some((s) => s.status === "working"),
        })
        .then((j) => j.skipped && logger.info("native.db compaction not run", { reason: j.skipped }))
        .catch((error) => logger.warn("native.db compaction failed", { error: String(error) }));
    }, 60_000).unref();
  }
  // The Agent SDK is fetched from npm on this Mac, not shipped: start it now so the first chat rarely waits.
  if (process.env.SQUEAK_AGENT_SDK_PREFETCH !== "off" && !agentSdkPresent()) {
    setTimeout(() => void prefetchAgentSdk(), 5_000).unref();
  }
  // Ponds: on for everyone (local ponds need no cloud); SQUEAK_FLOTILLA=off constructs nothing from src/flotilla.
  let shared: { sources: WorkspaceSources; placement: Placement; tools: AgentTools } | null = null;
  if (flotillaEnabled()) {
    shared = createSharedTools({
      store,
      workspaces,
      send: (id, text) => host.send(id, text),
      create: (spec) => starter.create(spec),
      // `start_chat` asks the Pond policy (spec 22.4) and takes the Pond's defaults when it has no chat of that kind.
      startGate: (projectId, sessionId) => flotilla?.service?.duckMayStart(projectId, sessionId) ?? { ok: true },
      defaultsFor: (projectId) => starter.defaultsFor(projectId),
      sources,
      placement,
      post: (id, kind, payload) => host.post(id, kind, payload),
      room,
      tasks,
      notebook,
      board,
      artifactShown: (projectId) => artifacts.changed(projectId),
      openShown: (req) => showRelay.request(req),
      pond: {
        prefs: new ProjectPrefs(supportDir),
        // A Ripple needs the cloud: a local pond has none, so only a published pond gets one.
        ripple: async (projectId, projectName, text, by) => {
          const service = flotilla?.service;
          if (!service) return;
          const pond = service.ensureLocalPond({ name: projectName, projectId });
          if (pond.local) {
            logger.info("pond upkeep: local pond, no Ripple", { pond: pond.id });
            return;
          }
          await service.ripple(pond.id, text, by ? { id: `agent:${by.toLowerCase()}`, name: by } : undefined);
        },
      },
    });
    flotilla = createFlotilla({
      host,
      starter,
      store,
      workspaces,
      ...shared,
      supportDir,
      room,
      tasks,
      view,
      notebook,
      // A local Pond's Delete is Remove from Squeak: the server's own removal (busy chats refuse with its sentence).
      removeProject: async (projectId) => {
        server?.removeProject(projectId);
      },
    });
  }
  server = new NativeServer({
    host,
    store,
    workspaces,
    ...(flotilla && shared ? { flotilla, ...shared } : {}),
    sources,
    placement,
    starter,
    // `/state.pondStreams` (11.3a): the daemon reads this cached snapshot, never git.
    pondStreams: new PondStreamsSnapshot({
      store,
      streams: new PondStreams({ store, placement, workspaces, watch: true }),
    }),
    room,
    tasks,
    view,
    notebook,
    board,
    artifacts,
    showRelay,
    supportDir,
    tokenPath: defaultHookInstallPaths(supportDir).tokenPath,
    port,
  });
  await server.start();
  logger.info("squeak host listening", { port });
  // Streams whose folder and branch are both gone are archived. One `git show-ref` each, run as children the loop does
  // not wait on and after the host answers: the sync walk froze a host with ~120 streams for ~14 s on every start.
  void (async () => {
    for (const project of store.listProjects()) {
      await workspaces.reconcileGoneAsync(project.id).catch((error) => {
        logger.warn("squeak host could not check streams", { project: project.id, error: String(error) });
      });
    }
  })();
  // Git is asked about a folder only when something changed (`repo-state.ts`): watch the repositories from now on, and
  // work through the turns that predate stored turn files a little after start, away from the first reads.
  host.repoStates.enableWatching();
  setTimeout(() => host.startTurnFilesBackfill(), 3_000).unref();
  const stopLoopMonitor = startLoopMonitor({ warn: (message, data) => logger.warn(message, data) });
  const shutdown = (): void => {
    stopLoopMonitor();
    host.repoStates.close();
    void (async () => {
      flotilla?.stop();
      stopFolderSweep();
      await server.stop();
      await workspaces.shutdown();
      await host.stop();
      store.close();
      process.exit(0);
    })();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}
