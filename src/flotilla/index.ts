import path from "node:path";

import { defaultGit } from "../utils/git.js";

/** A pond thread the person starts without naming a mode begins in Skip approvals, like `NEW_THREAD_PERMISSION_MODE` in native/server.ts. */
const NEW_THREAD_MODE = "bypassPermissions";
import { CatalystStore } from "../cloud/catalyst-store.js";
import { updateGate } from "../cloud/client-version.js";
import { CLOUD_OFF_LINE, cloudEnabled } from "../cloud/enabled.js";
import { activeLocation, createCloudStore, liveOptionsFor, readCloudConfig } from "../cloud/config.js";
import type { CloudLocation } from "../cloud/location.js";
import { Artifacts } from "../native/artifacts.js";
import { pondOf } from "../native/pond-of.js";
import { repoStates } from "../native/repo-state.js";
import type { HostEvent } from "../native/host.js";
import type { SessionHost } from "../native/host.js";
import type { ChatStarter } from "../native/chat-starter.js";
import type { AgentTools } from "../native/agent-tools.js";
import type { NativeStore } from "../native/store.js";
import type { PondNotebook } from "../native/pond-notebook.js";
import { flag } from "../squeak/flags.js";
import type { Room } from "../native/room.js";
import type { RoomTasks } from "../native/room-tasks.js";
import type { RoomView } from "../native/room-view.js";
import type { WorkspaceSources } from "../native/workspace-sources.js";
import type { WorkspaceManager } from "../native/workspaces.js";
import { FlotillaBridge, type HostPort } from "./bridge.js";
import { watchRoomAsks } from "./room-asks.js";
import { FlotillaRoutes, startInPond, type RouteContext } from "./mount.js";
import { computerName, oldDefaults } from "./person.js";
import { HttpPondRelay } from "./relay.js";
import { HttpPondInvites } from "./invites-port.js";
import { RoomSync } from "./room-sync.js";
import { FlotillaService, type AccountPort } from "./service.js";
import type { ChangedFiles } from "./types.js";

export { FlotillaService } from "./service.js";
export { FlotillaBridge, type HostPort } from "./bridge.js";
export { FlotillaRoutes, type RouteContext } from "./mount.js";

/** On for everyone; `SQUEAK_FLOTILLA=off` is the off switch (nothing in this folder is then constructed). */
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
  starter: Pick<ChatStarter, "create" | "startInPond"> & Partial<Pick<ChatStarter, "defaultsFor" | "onCreated">>;
  store: NativeStore;
  workspaces: WorkspaceManager;
  sources: WorkspaceSources;
  tools: AgentTools;
  supportDir: string;
  /** The Room and its Tasks, carried to Members of a shared pond (`room-sync.ts`); without them nothing is published. */
  room?: Room;
  tasks?: RoomTasks;
  view?: RoomView;
  /** The Pond's Memory: published to Members of a shared pond as one document (`memory-sync.ts`, the `shareMemory` flag). */
  notebook?: PondNotebook;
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
export function hostPortFor(deps: Pick<FlotillaDeps, "host" | "store" | "tools">): HostPort {
  const { host, store, tools } = deps;
  return {
    onEvent(listener) {
      host.on("event", listener);
      return () => host.off("event", listener as (e: HostEvent) => void);
    },
    getSession: (id) => store.getSession(id),
    projectOf: (id) => {
      const s = store.getSession(id);
      return s ? (pondOf(store, s)?.id ?? null) : null;
    },
    openChats: (projectId) =>
      store
        .listSessions()
        .filter((s) => !s.archivedAt && store.duckOf(s.id).state === "open" && pondOf(store, s)?.id === projectId)
        .map((s) => s.id),
    duck: (id) => {
      const d = store.duckOf(id);
      const duckId = store.duckBySession(id)?.id;
      return { name: d.name, open: d.state === "open", ...(duckId ? { id: duckId } : {}) };
    },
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
    queue: (id) => host.queue(id),
    removeQueued: (id, queueId, by) => host.removeQueued(id, queueId, by),
    editQueued: (id, queueId, patch, by) => host.editQueued(id, queueId, patch, by),
    steerQueued: (id, queueId, by) => host.steerQueued(id, queueId, by),
    stop: (id, by) => host.interrupt(id, by ? { by } : {}),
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
    // An offline member's "last active": squeak-live's last-seen for their account, else their last Room post.
    memberLastSeen: (pondId) => (store instanceof CatalystStore ? store.memberLastSeen(pondId) : Promise.resolve(null)),
    lastPostAt: (pondId, memberId) => deps.store.lastPostAtBy(pondId, memberId),
    updateRequired: () => updateGate.required,
    supportDir: deps.supportDir,
    // The idempotency keys live in native.db (a 7-day ledger).
    idempotency: {
      get: (scope, key) => deps.store.idempotencyGet(scope, key),
      put: (scope, key, result, at) => deps.store.idempotencyPut(scope, key, result, at),
      purge: (before) => deps.store.idempotencyPurge(before),
    },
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
      if (!cloudEnabled()) throw new Error(CLOUD_OFF_LINE);
      const at = loc as CloudLocation | { provider: "catalyst"; relayUrl: string };
      if (at.provider === "catalyst" && pondToken) {
        // A hosted Mac's member store takes its notices from squeak-live, signed in with this Mac's key.
        const live = where ? liveOptionsFor(where, {}, `pond:${pondToken.slice(-12)}`) : undefined;
        return new CatalystStore({ baseUrl: at.relayUrl, pondToken, ...(live ? { live } : {}) });
      }
      if (at.provider === "catalyst" && !("relayKey" in at))
        throw new Error("This pond has no access on this Mac yet.");
      return createCloudStore(at as CloudLocation);
    },
  });
  // An invitation of this account changed (the relay's account notice): read the list again, so Join, Decline and a withdrawal
  // show without waiting for the next poll. The live stream is held open for it even before this Mac has a Pond.
  if (store instanceof CatalystStore) store.watchInvites(() => service.invites.invitationsChanged());
  const artifactsOf = new Artifacts({ store: deps.store });
  const bridge = new FlotillaBridge(service, hostPortFor(deps), {
    // A Duck closing, opening or renamed in the Room: its thread documents are rewritten.
    ...(deps.room
      ? {
          ducks: (onChange: (sessionId: string) => void) => {
            const room = deps.room!;
            const onThread = (f: { thread: { sessionId?: string | null } }): void => {
              if (f.thread.sessionId) onChange(f.thread.sessionId);
            };
            room.on("thread", onThread);
            return () => void room.off("thread", onThread);
          },
        }
      : {}),
    // A chat started here: a Pond on the owner's devices shares it (the ChatStarter is the one way a chat starts).
    ...(deps.starter.onCreated
      ? { chatStarted: (onStarted: (sessionId: string) => void) => deps.starter.onCreated!(onStarted) }
      : {}),
    // Once after start, the Owner's open Ducks in shared Ponds are shared so Members can read them (read-only).
    backfillPeopleMs: 20_000,
    // A member's thread on this Mac: in the pond's folder (Main for a git pond), always asking first.
    startChat: (projectId, spec) => startInPond(deps.starter, projectId, spec),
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
    deps.room && deps.tasks
      ? new RoomSync({
          service,
          room: deps.room,
          tasks: deps.tasks,
          ...(deps.view ? { view: deps.view } : {}),
          store: deps.store,
          decisionsFile: path.join(deps.supportDir, "flotilla", "member-decisions.json"),
          ...(deps.notebook ? { notebook: deps.notebook, shareMemory: () => flag("shareMemory") } : {}),
        })
      : null;
  const routes = new FlotillaRoutes({
    service,
    bridge,
    ...(roomSync ? { roomSync } : {}),
    projects: () => deps.store.listProjects(),
    ...(deps.starter.defaultsFor ? { startDefaults: (id: string | null) => deps.starter.defaultsFor!(id) } : {}),
    remoteOf: async (projectId, rootPath) => {
      const root = (projectId ? deps.store.getProject(projectId)?.rootPath : null) ?? rootPath;
      if (!root) return null;
      const onDisk = repoStates.remoteUrl(root);
      if (onDisk !== undefined) return onDisk || null;
      try {
        return (await git(root, ["remote", "get-url", "origin"])).trim() || null;
      } catch {
        return null;
      }
    },
    starter: deps.starter,
    startOwn: async (remote, spec) => {
      const want = normalizeRemote(remote);
      let project = null as ReturnType<NativeStore["listProjects"]>[number] | null;
      for (const p of deps.store.listProjects()) {
        try {
          const onDisk = repoStates.remoteUrl(p.rootPath);
          if (normalizeRemote(onDisk ?? (await git(p.rootPath, ["remote", "get-url", "origin"]))) === want) {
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
        origin: { kind: "outside" },
        ...(spec.agentPrefix ? { agentPrefix: spec.agentPrefix } : {}),
        ...(spec.role ? { role: spec.role } : {}),
        ...(spec.role && spec.modelPicked ? { modelPicked: true } : {}),
      });
      return { sessionId: session.id };
    },
  });
  service.start();
  // An install made before real names kept the login name and hostname: bring them up to date (and republish).
  void service.updateOwnProfile({ nest: computerName() }, oldDefaults()).catch(() => undefined);
  bridge.start();
  roomSync?.start();
  const stopAsks = deps.room ? watchRoomAsks(deps.room, deps.store, bridge) : null;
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
      stopAsks?.();
      roomSync?.stop();
      bridge.stop();
      service.stop();
    },
  };
}
