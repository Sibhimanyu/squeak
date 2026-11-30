import { defaultGit } from "../utils/git.js";
import { logger } from "../utils/logger.js";

/** A pond thread the person starts without naming a mode begins in Skip approvals, like `NEW_THREAD_PERMISSION_MODE` in native/server.ts. */
const NEW_THREAD_MODE = "bypassPermissions";
import { CatalystStore } from "../cloud/catalyst-store.js";
import { updateGate } from "../cloud/client-version.js";
import { activeLocation, createCloudStore, readCloudConfig } from "../cloud/config.js";
import type { CloudLocation } from "../cloud/location.js";
import { Artifacts } from "../native/artifacts.js";
import type { HostEvent } from "../native/host.js";
import type { SessionHost } from "../native/host.js";
import type { ChatStarter } from "../native/chat-starter.js";
import type { AgentTools } from "../native/agent-tools.js";
import type { NativeStore } from "../native/store.js";
import type { Room } from "../native/room.js";
import type { RoomTasks } from "../native/room-tasks.js";
import type { WorkspaceSources } from "../native/workspace-sources.js";
import type { WorkspaceManager } from "../native/workspaces.js";
import { MainRepoFinder } from "../fleet/repo-identity.js";
import { FlotillaBridge, type HostPort } from "./bridge.js";
import { FlotillaRoutes, type RouteContext, type StartSpec } from "./mount.js";
import { computerName, oldDefaults } from "./person.js";
import { HttpPondRelay } from "./relay.js";
import { HttpPondInvites } from "./invites-port.js";
import { RoomSync } from "./room-sync.js";
import { FlotillaService, type AccountPort } from "./service.js";
import { FlotillaError, type ChangedFiles } from "./types.js";

export { FlotillaService } from "./service.js";
export { FlotillaBridge, type HostPort } from "./bridge.js";
export { FlotillaRoutes, type RouteContext } from "./mount.js";

/** On for everyone; `SQUEAK_FLOTILLA=off` is the off switch (nothing in this folder is then constructed). */
/**
 * `SQUEAK_CLEAN_START=on` runs the start-clean migration once at start (`FlotillaService.startClean`): shared Ponds become
 * local again on this Owner's Mac. Off until the clean-start release flips it, so no Mac loses its shared Ponds before the
 * cloud's Pond data has been cleared (docs/cloud-layer.md, "Clean start").
 */
export const cleanStartRequested = (env: NodeJS.ProcessEnv = process.env): boolean => env.SQUEAK_CLEAN_START === "on";
export const flotillaEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => env.SQUEAK_FLOTILLA !== "off";

export interface Flotilla {
  service: FlotillaService | null;
  /** The Room's sync with Members, when the host has a Room. */
  roomSync?: RoomSync | null;
  bridge: FlotillaBridge | null;
  /** Handles `/native/ponds/*`. */
  handle(ctx: RouteContext): Promise<boolean>;
  /**
   * "Remove from Squeak" of a project: a plain sentence when its pond is shared (removing the project would leave the pond,
   * its people and its invites with nothing to open it from), else null.
   */
  projectRemovalBlock?(projectId: string): string | null;
  /** Ends the project's shared Pond (delete for everyone, cloud first) before the project is removed. */
  endProjectPond?(projectId: string): Promise<void>;
  /** The project is gone: its pond, if it never left this Mac, goes with it. */
  projectRemoved?(projectId: string): void;
  /** The pond records the directory is built from. */
  records?(): Promise<import("./directory.js").DirRecord[]>;
  stop(): void;
}

export interface FlotillaDeps {
  host: SessionHost;
  /** The one way a chat starts (placement, Duck link); the host's own create is never called from here. */
  starter: Pick<ChatStarter, "create"> & Partial<Pick<ChatStarter, "defaultsFor">>;
  store: NativeStore;
  workspaces: WorkspaceManager;
  sources: WorkspaceSources;
  tools: AgentTools;
  supportDir: string;
  /** The Room and its Tasks, carried to Members of a shared pond (`room-sync.ts`); without them nothing is published. */
  room?: Room;
  jobs?: RoomTasks;
  /** The host's "Remove from Squeak" for a project; a local Pond's Delete runs it (PondEnding). */
  removeProject?: (projectId: string) => Promise<void>;
}

const git = async (cwd: string, args: string[]): Promise<string> => {
  const r = await defaultGit.run(cwd, args, { timeout: 15_000, maxBuffer: 8 * 1024 * 1024 });
  if (!r.ok) throw new Error(r.stderr || `git exited ${String(r.code)}`);
  return r.stdout;
};

const normalizeRemote = (url: string): string =>
  url
    .trim()
    .replace(/^git@([^:]+):/, "https://$1/")
    .replace(/\.git$/, "")
    .replace(/\/+$/, "")
    .toLowerCase();

/** The adapter from the real host to the port the bridge uses. */
/**
 * Starts a chat in a project this Mac holds: a new workspace when it is a git repository, the folder itself when it is
 * not (a pond can be any folder). Null when the project is not here.
 */
export async function startInProject(
  deps: Pick<FlotillaDeps, "store" | "workspaces" | "starter">,
  projectId: string,
  spec: StartSpec,
): Promise<{ sessionId: string } | null> {
  const project = deps.store.getProject(projectId);
  if (!project) return null;
  if (spec.workspaceId) {
    // An existing stream: it must be one of this project's, still there.
    const existing = deps.store.getWorkspace(spec.workspaceId);
    if (!existing || existing.projectId !== project.id) {
      throw new FlotillaError("That stream is not in this pond's project.", 404);
    }
    if (existing.state === "archived") throw new FlotillaError("That stream is archived.", 400);
    const session = await deps.starter.create({
      cwd: existing.path,
      agent: spec.agent,
      model: spec.model,
      permissionMode: spec.permissionMode ?? NEW_THREAD_MODE,
      ...(spec.effort ? { effort: spec.effort } : {}),
      workspaceId: existing.id,
      text: spec.text,
      ...(spec.agentPrefix ? { agentPrefix: spec.agentPrefix } : {}),
      ...(spec.role ? { role: spec.role } : {}),
    });
    return { sessionId: session.id };
  }
  // The project's own kind decides (a plain folder inside some other repository is still a plain folder), and a
  // `git` project whose repository vanished still runs in its folder.
  let isRepo = project.kind === "git";
  if (isRepo) {
    try {
      await git(project.rootPath, ["rev-parse", "--git-dir"]);
    } catch {
      isRepo = false;
    }
  }
  // Main: the pond's own folder, whatever it is; no stream is made.
  const ws = isRepo && !spec.main ? deps.workspaces.createWorkspace(project.id) : null;
  const session = await deps.starter.create({
    cwd: ws ? ws.path : project.rootPath,
    agent: spec.agent,
    model: spec.model,
    permissionMode: spec.permissionMode ?? NEW_THREAD_MODE,
    ...(spec.effort ? { effort: spec.effort } : {}),
    ...(ws ? { workspaceId: ws.id } : {}),
    text: spec.text,
    ...(spec.agentPrefix ? { agentPrefix: spec.agentPrefix } : {}),
    ...(spec.role ? { role: spec.role } : {}),
  });
  return { sessionId: session.id };
}

export function hostPortFor(deps: Pick<FlotillaDeps, "host" | "store" | "tools">): HostPort {
  const { host, store, tools } = deps;
  return {
    onEvent(listener) {
      host.on("event", listener);
      return () => host.off("event", listener as (e: HostEvent) => void);
    },
    getSession: (id) => store.getSession(id),
    workspace: (id) => {
      const w = store.getWorkspace(id);
      return w ? { name: w.name, branch: w.branch } : null;
    },
    messagesAfter: (id, seq, limit) => store.messagesAfter(id, seq, limit),
    timelineTail: (id) => {
      try {
        return host.timelinePage(id, { turns: 30 }).events;
      } catch {
        return [];
      }
    },
    openRequests: (id) => store.openRequests(id),
    send: (id, text, options) => host.send(id, text, options),
    respond: (requestId, resolution) => void host.respond(requestId, resolution),
    stop: (id) => host.interrupt(id),
    note: (id, text, by) => host.post(id, "system/pond-sender", { text, by }),
    setGuestTurn: (id, on) => host.setGuestTurn(id, on),
    async diff(id, file) {
      try {
        return await tools.call(id, "stream_changes", { path: file });
      } catch {
        return null;
      }
    },
    async changes(id): Promise<ChangedFiles | null> {
      try {
        const stat = await tools.call(id, "stream_changes", { summaryOnly: true });
        const rows = [...stat.matchAll(/^\s*(\S.*?)\s+\|\s+(\d+)/gm)];
        const paths = rows.map((m) => m[1]!);
        const summary = /(\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?/.exec(stat);
        if (!summary) return null;
        return {
          files: Number(summary[1]),
          added: Number(summary[2] ?? 0),
          removed: Number(summary[3] ?? 0),
          paths: paths.slice(0, 200),
          fileStats: rows.slice(0, 200).map((m) => ({ path: m[1]!, changes: Number(m[2]) })),
        };
      } catch {
        return null;
      }
    },
  };
}

/** Builds Flotilla for the host process; call only when `flotillaEnabled()`. Works with no cloud: local ponds only. */
export function createFlotilla(deps: FlotillaDeps, location?: CloudLocation | null): Flotilla {
  const config = readCloudConfig(deps.supportDir);
  const where =
    location === undefined ? activeLocation(config, process.env.SQUEAK_REMOTE_DATABASE_URL ?? null) : location;
  const catalystRelay =
    where?.provider === "catalyst"
      ? new HttpPondRelay(where.relayUrl, where.relayKey, undefined, where.hosted === true)
      : null;
  // The Squeak account behind this Mac (a hosted Mac's own key says whose Mac it is). A name comes only from here.
  const hostedAccount = () => readCloudConfig(deps.supportDir)?.hosted ?? null;
  const account: AccountPort = {
    name: () => (where?.provider === "catalyst" && where.hosted ? (hostedAccount()?.name ?? null) : null),
    email: () => (where?.provider === "catalyst" && where.hosted ? (hostedAccount()?.email ?? null) : null),
    names: async (ids) => (catalystRelay ? catalystRelay.names(ids) : { names: {} }),
  };
  // The one live stream of this Mac (squeak-live) tells the service its connection state; absent, the old path runs.
  const connectionChanged = (): void => service.connectionChanged();
  updateGate.onChange(connectionChanged);
  const store = where ? createCloudStore(where, { onLiveState: connectionChanged }) : null;
  const service: FlotillaService = new FlotillaService({
    account,
    // No cloud set up: the service still works, with local ponds only, and makes no network call.
    store,
    liveState: () => (store instanceof CatalystStore ? store.liveState() : null),
    updateRequired: () => updateGate.required,
    supportDir: deps.supportDir,
    ...(deps.removeProject ? { removeProject: deps.removeProject } : {}),
    nest: computerName(),
    ...(where ? { location: where } : {}),
    // Catalyst: an owner holds the relay key and asks the relay for pond tokens; a member holds
    // only a pond token and the relay's URL (docs/ponds.md, "Scoped tokens").
    ...(catalystRelay ? { relay: catalystRelay } : {}),
    ...(where?.provider === "catalyst"
      ? {
          invites: new HttpPondInvites(where.relayUrl, where.relayKey, undefined, where.hosted === true, () =>
            account.name(),
          ),
        }
      : {}),
    storeFor: (loc, pondToken) => {
      const at = loc as CloudLocation | { provider: "catalyst"; relayUrl: string };
      if (at.provider === "catalyst" && pondToken) return new CatalystStore({ baseUrl: at.relayUrl, pondToken });
      if (at.provider === "catalyst" && !("relayKey" in at))
        throw new Error("This pond has no access on this Mac yet.");
      return createCloudStore(at as CloudLocation);
    },
  });
  // An invitation of this account changed (the relay's account notice): read the list again, so Join, Decline and a withdrawal
  // show without waiting for the next poll. The live stream is held open for it even before this Mac has a Pond.
  if (store instanceof CatalystStore) store.watchInvites(() => service.invitationsChanged());
  const artifactsOf = new Artifacts({ store: deps.store });
  const bridge = new FlotillaBridge(service, hostPortFor(deps), {
    // A member's thread on this Mac: in the pond's folder (Main for a git pond), always asking first.
    startChat: (projectId, spec) => startInProject(deps, projectId, spec),
    // What a member of a pond may be handed: outputs from non-private chats, never source code.
    artifacts: (projectId, privateSessionIds) =>
      artifactsOf.shareable(projectId, privateSessionIds).map((a) => ({
        id: a.id,
        absPath: a.path,
        path: a.id,
        name: a.name,
        kind: a.kind,
        source: a.source,
        modifiedAt: a.modifiedAt,
        size: a.size,
        ...(a.duckName ? { duckName: a.duckName } : {}),
        ...(a.branch ? { branch: a.branch } : {}),
      })),
  });
  const roomSync =
    deps.room && deps.jobs ? new RoomSync({ service, room: deps.room, jobs: deps.jobs, store: deps.store }) : null;
  const routes = new FlotillaRoutes({
    service,
    bridge,
    ...(roomSync ? { roomSync } : {}),
    projects: () => deps.store.listProjects(),
    ...(deps.starter.defaultsFor ? { startDefaults: (id: string | null) => deps.starter.defaultsFor!(id) } : {}),
    remoteOf: async (projectId, rootPath) => {
      const root = (projectId ? deps.store.getProject(projectId)?.rootPath : null) ?? rootPath;
      if (!root) return null;
      try {
        return (await git(root, ["remote", "get-url", "origin"])).trim() || null;
      } catch {
        return null;
      }
    },
    startInProject: (projectId, spec) => startInProject(deps, projectId, spec),
    startOwn: async (remote, spec) => {
      const want = normalizeRemote(remote);
      let project = null as ReturnType<NativeStore["listProjects"]>[number] | null;
      for (const p of deps.store.listProjects()) {
        try {
          if (normalizeRemote(await git(p.rootPath, ["remote", "get-url", "origin"])) === want) {
            project = p;
            break;
          }
        } catch {
          // not a repository with an origin
        }
      }
      project ??= await deps.sources.clone(remote);
      const ws = deps.workspaces.createWorkspace(project.id);
      const session = await deps.starter.create({
        cwd: ws.path,
        agent: spec.agent,
        model: spec.model,
        permissionMode: spec.permissionMode ?? NEW_THREAD_MODE,
        ...(spec.effort ? { effort: spec.effort } : {}),
        workspaceId: ws.id,
        text: spec.text,
        ...(spec.agentPrefix ? { agentPrefix: spec.agentPrefix } : {}),
        ...(spec.role ? { role: spec.role } : {}),
      });
      return { sessionId: session.id };
    },
  });
  if (cleanStartRequested()) {
    const cleaned = service.startClean();
    if (cleaned.madeLocal || cleaned.dropped) logger.info("clean start: shared ponds are local again", { ...cleaned });
  }
  service.start();
  // The one-time repair (idempotent: nothing to do after the first run): ponds.json obeys the directory's invariants.
  try {
    const done = service.repairPonds(
      deps.store
        .listProjects()
        .map((p) => ({ id: p.id, name: p.name, remote: new MainRepoFinder().identity(p.rootPath)?.remote ?? null })),
    );
    for (const a of done) logger.info("pond repair", { op: a.op, pond: a.pondId, name: a.name, why: a.why });
  } catch (error) {
    logger.warn("pond repair failed; ponds.json is unchanged", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  // An install made before real names kept the login name and hostname: bring them up to date (and republish).
  void service.updateOwnProfile({ nest: computerName() }, oldDefaults()).catch(() => undefined);
  bridge.start();
  roomSync?.start();
  return {
    service,
    bridge,
    roomSync,
    handle: (ctx) => routes.handle(ctx),
    projectRemovalBlock: (projectId) => service.projectRemovalBlock(projectId),
    endProjectPond: (projectId) => service.endProjectPond(projectId),
    projectRemoved: (projectId) => service.projectRemoved(projectId),
    records: () => service.directoryRecords(),
    stop: () => {
      roomSync?.stop();
      bridge.stop();
      service.stop();
    },
  };
}
