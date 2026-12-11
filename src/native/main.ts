import { flag, initFlags } from "../squeak/flags.js";
import { startFolderMigration } from "./folder-migration.js";
import { SetUpCopies } from "./set-up-copies.js";
import path from "node:path";

import { reapOrphanedAgents, setAgentLedger } from "./agent-procs.js";

import { defaultHookInstallPaths } from "../fleet/hook-install.js";
import { ProjectPrefs } from "./project-prefs.js";
import { logger } from "../utils/logger.js";
import { startSystemProxy } from "../squeak/system-proxy.js";
import { adoptLoginShellPath } from "./shell-env.js";
import { DEFAULT_HOST_PORT } from "./server.js";
import { NativeStore } from "./store.js";
import { flotillaEnabled } from "../flotilla/index.js";
import { agentSdkPresent, prefetchAgentSdk } from "./agent-sdk.js";
import { backfillSummaries } from "./room-handoff-summary.js";
import { composeNative } from "./compose.js";
import { manageRoomMirrors, type MirrorLink } from "../cliq/index.js";
import { asksPort } from "../mirror/ask-port.js";
import { duckThreadPort } from "./duck-thread-port.js";
import { suggestionPort } from "../mirror/suggestion-port.js";
import { controlsPort } from "../mirror/task-control-port.js";
import { startLoopMonitor } from "./loop-monitor.js";

/** `squeakd host`: Squeak's own session host. `native.db` (not `squeak.db`, which the daemon's bridge already owns). */
/** The host is its own process: it must read `<supportDir>/flags.json` itself, as the daemon's config load does, or a
 * flag set in the file (not the environment) is on in the daemon and off in the host. */
export function initHostFlags(supportDir: string): void {
  initFlags(supportDir);
}

export async function runHost(supportDir: string): Promise<void> {
  initHostFlags(supportDir);
  // Before anything starts an agent or a script: they inherit this PATH.
  logger.info("squeakd host PATH", { from: adoptLoginShellPath() });
  startSystemProxy();
  // A host that died hard leaves its `claude`/`codex` children running: end them before starting our own.
  const agentLedger = path.join(supportDir, "host-agents.json");
  try {
    const reaped = await reapOrphanedAgents(agentLedger);
    if (reaped.length) logger.warn("squeakd host reaped orphaned agent processes", { pids: reaped });
  } catch (error) {
    logger.warn("squeakd host could not reap orphaned agents", { error: String(error) });
  }
  setAgentLedger(agentLedger);
  void new ProjectPrefs(supportDir).migrateIcons().catch(() => undefined);
  const store = new NativeStore(path.join(supportDir, "native.db"));
  const port = Number.parseInt(process.env.SQUEAK_HOST_PORT ?? "", 10) || DEFAULT_HOST_PORT;
  // The one graph, built in `compose.ts` the same way the tests build it. Ponds: on for everyone (local ponds need no
  // cloud); SQUEAK_FLOTILLA=off constructs nothing from src/flotilla.
  // The Room mirror's inbound, answered once the mirror is up (only when a Pond is bound to Cliq).
  const mirrorLink: MirrorLink = {
    inbound: null,
  };
  const graph = composeNative(
    {
      store,
      supportDir,
      port,
      tokenPath: defaultHookInstallPaths(supportDir).tokenPath,
      watchStreams: true,
      ...(flotillaEnabled() ? { flotilla: {} } : {}),
    },
    { mirrorInbound: (body) => mirrorLink.inbound?.(body) ?? null },
  );
  manageRoomMirrors({
    store,
    supportDir,
    room: graph.room,
    link: mirrorLink,
    taskPostId: (id) => graph.tasks.get(id)?.task.messageId ?? null,
    taskCards: { watch: (fn) => graph.work.watch(fn), card: (id) => graph.tasks.cardOf(id) },
    // The Suggested Task card and its Go / New Duck / Drop buttons act through RoomTasks, like the Mac's.
    suggestions: suggestionPort(graph.tasks, { ownerName: () => graph.room.ownerName() }),
    // The question and Allow / Deny cards decide through RoomTasks too.
    asks: asksPort(graph.tasks, { ownerName: () => graph.room.ownerName() }),
    // The Task controls card (Ship it, Ask for changes, Retry) acts through RoomTasks and its action key ledger, like the Mac's route.
    controls: controlsPort(
      graph.tasks,
      {
        has: (scope, key) => store.idempotencyGet(scope, key) !== undefined,
        put: (scope, key) => store.idempotencyPut(scope, key, "done", Date.now()),
      },
      {
        ownerName: () => graph.room.ownerName(),
        ducksIn: (pondId) => store.listDucks(pondId).map((duck) => ({ id: duck.id, name: duck.name ?? duck.id })),
      },
    ),
    // A Duck's thread in Cliq is the same conversation as the Mac's panel: read through the same view, written as a thread turn.
    duckThreads: duckThreadPort({ store, room: graph.room, host: graph.host }),
    // A linked Cliq person is a Member by their Squeak account: the Owner's Mac reads the Pond's Member documents.
    members: {
      memberFor: (projectId, accountId) => graph.flotilla?.service?.memberForAccount(projectId, accountId) ?? null,
    },
    sharedPondOfProject: (projectId) => graph.flotilla?.service?.sharedPondOfProject(projectId) ?? null,
    // A Member's "make it a task" from Cliq goes through the same approval gate as the Mac path, and the same hourly quota.
    tasks: graph.tasks,
    ...(graph.flotilla?.roomSync ? { memberSlots: graph.flotilla.roomSync.slots } : {}),
  });
  const { host, workspaces } = graph;
  // The one-time move of Pond folders into `~/squeak/<pond>/main` and `/streams` (flag `pondFolderMigration`, off until the
  // owner approves it). First pass before anything listens or watches, so no client or watcher holds an old path; a Pond
  // that is busy is tried again every 15 minutes (a watcher opened since then keeps the old path until the next start).
  let hostStarted = false;
  const folderMigration = startFolderMigration(
    {
      store,
      folders: workspaces.folders,
      rowsStale: () => !hostStarted,
      setUpCopies: new SetUpCopies(supportDir),
      scriptRunning: (id) => workspaces.scriptRunning(id),
      sessionActive: (id) => host.runnerBusy(id),
      standDown: (id) => (hostStarted ? host.standDown(id) : Promise.resolve()), // no agent exists before the host starts
    },
    { enabled: flag("pondFolderMigration") },
  );
  await folderMigration.runNow();
  hostStarted = true;
  const running = await graph.run();
  logger.info("squeakd host listening", { port });
  // One-time, capped, in the background: old Duck-to-Duck posts get a summary line (resumes at the next start if capped).
  setTimeout(() => {
    void backfillSummaries({
      store,
      writers: graph.summaryWriters,
      onWritten: (row) => graph.room.emit("post-updated", row),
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
  // Streams whose folder and branch are both gone are archived. One `git show-ref` each, run as children the loop does
  // not wait on and after the host answers: the sync walk froze a host with ~120 streams for ~14 s on every start.
  void (async () => {
    for (const project of store.listProjects()) {
      await workspaces.reconcileGoneAsync(project.id).catch((error) => {
        logger.warn("squeakd host could not check streams", { project: project.id, error: String(error) });
      });
    }
  })();
  // Git is asked about a folder only when something changed (`repo-state.ts`): watch the repositories from now on, and
  // work through the turns that predate stored turn files a little after start, away from the first reads.
  host.repoStates.enableWatching();
  setTimeout(() => host.startTurnFilesBackfill(), 3_000).unref();
  const stopLoopMonitor = startLoopMonitor({ warn: (message, data) => logger.warn(message, data) });
  const shutdown = (): void => {
    folderMigration.stop();
    stopLoopMonitor();
    host.repoStates.close();
    void (async () => {
      await running.stop();
      process.exit(0);
    })();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}
