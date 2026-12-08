import type { PowerState } from "../machine/power-mode.js";
import type { AwakeEnd, AwakeState } from "../machine/awake-session.js";
import type { HeatState } from "../machine/heat.js";
import type { HotspotState } from "../machine/hotspot.js";
import type { LidActionSettings, OpenActionSettings } from "../machine/lid-actions.js";
import type { AwakeRules } from "../machine/power-monitor.js";

/** The awake session as /state shows it (src/squeak/machine-host.ts assembles it). */
export interface AwakeView {
  state: AwakeState | null;
  lidReady: boolean;
  lastEnd: AwakeEnd | null;
  lidActions: LidActionSettings;
  /** What a session does while the lid is open; absent from a daemon without the open mode. */
  openActions?: OpenActionSettings;
  lidClosedNow: boolean;
  /** Sleep left disabled outside any session (a restore owed, or not Squeak's); null when none. */
  sleepProblem?: string | null;
  /** The effective safety floors (config, normalized); surfaces draw these, never their own numbers. */
  rules?: AwakeRules;
  /** Hotspot failover's name and status; never the password. */
  hotspot?: HotspotState;
  /** Temperatures, fans and what heat.ts is doing about them. */
  heat?: HeatState;
  /** Energy mode (machine/power-mode.ts); absent on a Mac with none. */
  power?: PowerState | null;
  /** What a message to a working chat does when it names no mode (fleet/send-default.ts). */
  sendDefault?: "queue" | "steer";
}
import path from "node:path";
import type { ClaudeLimits } from "./claude-limits.js";
import { CodexUsageReader } from "../usage/codex-usage.js";
import { DiffReader } from "./diff-view.js";
import { FleetMonitor } from "./fleet-monitor.js";
import { FleetStore } from "./fleet-store.js";
import { ClaudeCostReader } from "./claude-cost.js";
import { GitStateReader } from "./git-state.js";
import { HookIngressServer } from "./hook-ingress.js";
import { SpawnParents } from "./spawn-parents.js";
import { defaultHookInstallPaths } from "./hook-install.js";
import { ClaudeTranscriptObserver } from "./observers/claude-transcript.js";
import { CodexRolloutObserver } from "./observers/codex-rollout.js";
import { SqueakNativeObserver } from "./observers/squeak-native.js";
import type { LiveAgentProcess } from "./process-table.js";
import type { WatchSpec } from "./change-watcher.js";
import type { FleetDucklings, FleetSession } from "./types.js";
import type { FleetObserver } from "../addons.js";
import { ArchivedSessions } from "./archived-sessions.js";
import type { ProjectInference } from "./project-inference.js";
import { StateAssembler } from "./state-assembler.js";
import { fleetStateProviders } from "./state-providers.js";
import type { PondBoardRowWire, PondMemoryWire, PondStreamWire } from "../shared/shapes.js";
import type { RailAddonWire } from "./rail-addons.js";

export interface FleetRuntimeOptions {
  /** Observers add-ons supply (a host app's chats), read at every refresh; each is inert while its add-on is off. */
  observers?: () => FleetObserver[];
  /** Which agent processes are alive (the external add-ons'); absent: none is known to be. */
  liveness?: { observe(): Promise<LiveAgentProcess[]> };
  /** Whether agent hook events are used (an external add-on is on); false: answered 200 and dropped. */
  acceptHooks?: () => boolean;
  /** More files whose change should refresh the fleet at once (an add-on host's database). */
  watch?: () => WatchSpec[];
  /** Fields add-ons add to `/state` (which add-ons are enabled, and what each reports about itself). */
  stateFields?: () => Record<string, unknown>;
  /** Every Pond's Streams for `/state.pondStreams` (11.3a): a plain read of a cached snapshot, never git or the host. */
  pondStreams?: () => Record<string, PondStreamWire[]>;
  /** Each Pond's `memory.unseen` for `/state.pondMemory` (10.3): a plain read of the last host answer. */
  pondMemory?: () => Record<string, PondMemoryWire>;
  /** Add-ons with an icon on a Pond's rail, for `/state.railAddons`: each module reports itself (rail-addons.ts). */
  railAddons?: () => RailAddonWire[];
  /** Each Pond's Board for `/state.pondBoard` (spec 30): a plain read of the last host answer. */
  pondBoard?: () => Record<string, PondBoardRowWire[]>;
  /** Each Pond's unread and mention counts for `/state.deskGlance.rooms` (27.1): a plain read of the last host answer. */
  roomUnread?: () => Record<string, { unread: number; mentions: number }>;
  /** Whether the session host answered last time, for the duck's offline mood; absent reads as reachable. */
  hostReachable?: () => boolean;
  /** The hosted cloud's state for `/state` `.cloud.hosted` (cloud/hosted.ts `HostedView`); absent: no `cloud` key. */
  cloudHosted?: () => unknown;
  /** Squeak's own session host's database (`<support dir>/native.db`); absent: no native chats are seen. */
  nativeDbPath?: string;
  /** Where the fleet's own SQLite state lives. */
  stateDbPath: string;
  /** Directory holding the hook token and installed hook script. */
  supportDir: string;
  hookPort: number;
  pollIntervalMs: number;
  activeWindowMs: number;
  idleAfterMs: number;
  contextPressurePercent: number;
  codexQuotaWarnPercent: number;
  /** Marks sessions with what enabled add-ons know about them, e.g. a workflow waiting on the human (src/addon-host.ts). */
  annotator?: { annotate(sessions: FleetSession[]): FleetSession[] } | null;
  /** Infers which project a session belongs to for `/state` (project-inference.ts); absent: no project fields. */
  projects?: ProjectInference | null;
  /** The directory id of a session's pond (the phone view's own placement); undefined/null: none. Late-bound by the daemon. */
  pondIdOf?: (session: FleetSession) => string | null;
}

export interface FleetRuntime {
  store: FleetStore;
  /** Squeak-side archive of threads Squeak does not run (`archived-sessions.json`). */
  archived: ArchivedSessions;
  monitor: FleetMonitor;
  ingress: HookIngressServer;
  diff: DiffReader;
  codexUsage: CodexUsageReader;
  /**
   * Which sessions outside the host can be answered, so `/state` can say so.
   * Set by whoever owns the replier; until then only host chats can.
   */
  setCanReply(canReply: ((session: FleetSession) => boolean) | null): void;
  /**
   * Where a finished session's last message is read from, so a turn that ends on a question reads as
   * waiting on you. Set by whoever owns the replier; until then nothing reads as asking.
   */
  setLastMessage(read: ((session: FleetSession) => string | null) | null): void;
  /** Where a Squeak chat's background helpers are read from: the session host, by native session id. */
  setNativeDucklings(read: (() => Promise<Map<string, FleetDucklings>>) | null): void;
  /** Where /state reads Claude's last plan-limit reading from. */
  setClaudeLimits(read: (() => ClaudeLimits | null) | null): void;
  /** Where /state reads the awake session from (machine/awake-session.ts). */
  setAwake(read: (() => AwakeView) | null): void;
}

/**
 * Assemble the whole fleet stack: observers, monitor, hook ingress, git.
 *
 * Extracted from the bridge so Squeak can own it instead. Only one
 * process may run this at a time — two would bind the same hook port and
 * double every notification.
 */
export function createFleetRuntime(options: FleetRuntimeOptions): FleetRuntime {
  const store = new FleetStore(options.stateDbPath);
  const observerWindow = { activeWithinMs: options.activeWindowMs, idleAfterMs: options.idleAfterMs };

  const spawnParents = new SpawnParents({ file: path.join(options.supportDir, "spawn-parents.json") });
  const archived = new ArchivedSessions({ file: path.join(options.supportDir, "archived-sessions.json") });
  const monitor = new FleetMonitor(
    {
      spawnParents,
      archived,
      store,
      ...(options.observers ? { observers: options.observers } : {}),
      claude: new ClaudeTranscriptObserver(observerWindow),
      codex: new CodexRolloutObserver(observerWindow),
      native: options.nativeDbPath ? new SqueakNativeObserver({ dbPath: options.nativeDbPath }) : null,
      liveness: options.liveness ?? null,
      git: new GitStateReader(),
      codexUsage: new CodexUsageReader(),
      claudeCost: new ClaudeCostReader(),
      annotator: options.annotator ?? null,
    },
    {
      pollIntervalMs: options.pollIntervalMs,
      watch: () => [...watchSpecsFor(options.nativeDbPath), ...(options.watch?.() ?? [])],
      contextPressurePercent: options.contextPressurePercent,
      codexQuotaWarnPercent: options.codexQuotaWarnPercent,
    },
  );

  let canReply: ((session: FleetSession) => boolean) | null = null;
  let claudeLimits: (() => ClaudeLimits | null) | null = null;
  let awake: (() => AwakeView) | null = null;
  const state = StateAssembler.of(
    fleetStateProviders({
      monitor,
      canReply: () => canReply,
      claudeLimits: () => claudeLimits?.() ?? null,
      awake: () => awake?.() ?? null,
      stateFields: options.stateFields,
      pondStreams: options.pondStreams,
      pondMemory: options.pondMemory,
      pondBoard: options.pondBoard,
      railAddons: options.railAddons,
      roomUnread: options.roomUnread,
      hostReachable: options.hostReachable,
      cloudHosted: options.cloudHosted,
      projects: options.projects,
      pondIdOf: options.pondIdOf,
    }),
    {
      // No staleAfterMs: add-on fields, limits, awake and pond streams never call invalidate(), so a clean cache past the
      // TTL must still rebuild. Waiters wake early on a snapshot or hook event; set one only once every source signals.
      onBuilt: () => {
        // Git remotes are read for what renders, off this request; the next read has them.
        if (options.projects) {
          void options.projects.warm([...monitor.snapshot.active, ...monitor.snapshot.sessions.slice(0, 80)]);
        }
      },
    },
  );

  monitor.onSnapshot(() => state.invalidate());

  const ingress = new HookIngressServer({
    port: options.hookPort,
    tokenPath: defaultHookInstallPaths(options.supportDir).tokenPath,
    onEvent: (event) => {
      monitor.ingestHookEvent(event);
      state.invalidate();
    },
    ...(options.acceptHooks ? { acceptEvents: options.acceptHooks } : {}),
    onSpawn: async (sessionId, hookPid) => {
      if (await spawnParents.observeHook(sessionId, hookPid)) void monitor.refresh();
    },
    state,
    onStateRead: () => monitor.noteReader(),
  });

  return {
    store,
    archived,
    monitor,
    ingress,
    diff: new DiffReader(),
    codexUsage: new CodexUsageReader(),
    setCanReply: (next) => {
      canReply = next;
    },
    setLastMessage: (next) => {
      monitor.setLastMessageSource(next);
    },
    setNativeDucklings: (next) => {
      monitor.setNativeDucklingsSource(next);
    },
    setClaudeLimits: (next) => {
      claudeLimits = next;
    },
    setAwake: (next) => {
      awake = next;
    },
  };
}

/**
 * What to watch so a change is seen in a quarter second, not at the next poll:
 * Squeak's own session host's database (an enabled add-on adds its own folders, which `rewatch()` picks up). The periodic poll remains the safety net.
 */
export function watchSpecsFor(nativeDbPath?: string): WatchSpec[] {
  const native = nativeDbPath
    ? [{ dir: path.dirname(nativeDbPath), names: [path.basename(nativeDbPath), `${path.basename(nativeDbPath)}-wal`] }]
    : [];
  return [...native];
}
