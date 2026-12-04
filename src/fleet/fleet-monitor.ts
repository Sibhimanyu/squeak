import { logger } from "../utils/logger.js";
import { DEFAULT_CONTEXT_PRESSURE_PERCENT } from "./attention.js";
import type { FleetStore } from "./fleet-store.js";
import { BackgroundWorkReader } from "./background-work.js";
import type { SpawnParents } from "./spawn-parents.js";
import { isSessionEndEvent, stateFromHookEvent } from "./hook-protocol.js";
import { Coalescer, realTimers, realWatchDeps, watchFiles } from "./change-watcher.js";
import type { Timers, WatchDeps, WatchHandle, WatchSpec } from "./change-watcher.js";
import type { ClaudeTranscriptObserver } from "./observers/claude-transcript.js";
import type { CodexRolloutObserver } from "./observers/codex-rollout.js";
import type { SqueakNativeObserver } from "./observers/squeak-native.js";
import type { FleetObserver } from "../addons.js";
import type { CodexUsage, CodexUsageReader } from "../usage/codex-usage.js";
import type { ClaudeCostReader } from "./claude-cost.js";
import type { GitStateReader } from "./git-state.js";
import type { ArchivedSessions } from "./archived-sessions.js";
import type { LiveAgentProcess } from "./process-table.js";
import type { AttentionItem, FleetDucklings, FleetSession, HookEvent } from "./types.js";
import {
  buildSnapshotStages,
  DETACHED_BRANCH,
  newSnapshotContext,
  runStages,
  validateStages,
  type Stage,
} from "./snapshot-stages.js";
import { NoticeLog } from "./notice-log.js";

export interface FleetSnapshot {
  /** Everything the observers found, including the long tail of dead work. */
  sessions: FleetSession[];
  /** The handful running, stuck, or just finished. This is what gets shown. */
  active: FleetSession[];
  attention: AttentionItem[];
  generatedAt: string;
  /** OpenAI's account-wide rate-limit state, or null if never observed. */
  codexUsage: CodexUsage | null;
}

export interface FleetMonitorDependencies {
  store: FleetStore;
  /**
   * Observers an add-on supplies (a host app's chats), read at every refresh; each checks for itself whether its
   * add-on is enabled. Absent: only the built-in sources are read.
   */
  observers?: (() => FleetObserver[]) | null;
  /**
   * Core reads these in claimed mode only: the transcripts and rollouts that Squeak's own chats and a host's chats
   * name by session id, for their path, stall and loop signals. Everything else on the Mac is an external agent,
   * seen only through an enabled add-on's observers (addons/claude-external, addons/codex-external).
   */
  claude: ClaudeTranscriptObserver;
  codex: CodexRolloutObserver;
  /** Optional: without it Squeak's own session host's chats are simply not seen. */
  native?: SqueakNativeObserver | null;
  /** Optional: which agent processes are alive, from the external add-ons; without it none is known to be. */
  liveness?: { observe(): Promise<LiveAgentProcess[]> } | null | undefined;
  /** Optional: Squeak-side archive for threads Squeak does not run (archived-sessions.ts); without it none is hidden. */
  archived?: ArchivedSessions | null;
  /** Optional: who started which agent (spawn-parents.ts); without it nothing is nested or hidden. */
  spawnParents?: SpawnParents | null;
  /** Optional: without it the radar simply shows no working-tree detail. */
  git?: GitStateReader | null;
  /** Optional: without it a session's cost only ever shows what Claude Code itself reported. */
  claudeCost?: ClaudeCostReader | null;
  /** Optional: without it Codex quota is simply never shown or pushed. */
  codexUsage?: CodexUsageReader | null;
  /**
   * Optional: marks sessions directing a workflow that waits on the human
   * (an add-on's annotators, src/addon-host.ts). Without one they read as plain Claude sessions.
   */
  annotator?: { annotate(sessions: FleetSession[]): FleetSession[] } | null;
  /**
   * Optional: the agent's last message in full, for a finished session. Without it nothing is ever read as
   * asking a question. Set later with `setLastMessageSource`, since the replier that reads a host's
   * rows is built after the fleet.
   */
  lastMessage?: ((session: FleetSession) => string | null) | null;
}

export interface FleetMonitorOptions {
  pollIntervalMs?: number;
  /**
   * While nothing has read `/state` (see `noteReader`) and no watcher or hook has fired for `idleAfterMs`, the poll
   * runs only this often. Any request or event snaps back to `pollIntervalMs` at once. Default 30 s; 0 turns it off.
   */
  idlePollIntervalMs?: number;
  /** How long without a reader or an event counts as idle. Default 60 s. */
  idleAfterMs?: number;
  /** How long a hook burst is allowed to coalesce before we re-read state. */
  hookDebounceMs?: number;
  /** Snapshots unseen for this long are forgotten. */
  snapshotTtlMs?: number;
  /** Context share past which a session is flagged as close to compacting. */
  contextPressurePercent?: number;
  /** Codex quota usage past which a one-time warning is pushed. */
  codexQuotaWarnPercent?: number;
  now?: () => number;
  /**
   * Files whose changes should trigger a refresh right away (the host's
   * database, transcript folders). The periodic poll stays as the safety net.
   */
  /** Folders to watch; a function is read again by `rewatch()` (an add-on turned on or off changes what to watch). */
  watch?: WatchSpec[] | (() => WatchSpec[]);
  /** Burst window before a watched change refreshes. */
  watchDelayMs?: number;
  /** Never refresh from watch events more often than this. */
  watchMinGapMs?: number;
  /** Re-reads after a Stop hook for a chat the host still calls working. */
  stopFollowUpsMs?: number[];
  timers?: Timers;
  watchDeps?: WatchDeps;
}

const DEFAULT_POLL_INTERVAL_MS = 5_000;
const DEFAULT_IDLE_POLL_INTERVAL_MS = 30_000;
const DEFAULT_IDLE_AFTER_MS = 60_000;
const DEFAULT_WATCH_DELAY_MS = 250;
// A working agent writes all the time and a refresh costs ~440 ms (mostly the
// The host query), so file-change refreshes are at least 2 s apart: ~20% of a
// core at worst instead of ~40% at 600 ms. A finish still lands within ~2 s,
// and Stop-hook follow-ups catch the host's status flip.
const DEFAULT_WATCH_MIN_GAP_MS = 2_000;
/** The host flips status a moment after the turn-end row; look again soon, then less eagerly. */
const DEFAULT_STOP_FOLLOW_UPS_MS = [500, 1_500, 4_000];
const DEFAULT_HOOK_DEBOUNCE_MS = 400;
const DEFAULT_SNAPSHOT_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_CODEX_QUOTA_WARN_PERCENT = 85;
/**
 * Turns "what is on this machine" into "what needs you".
 *
 * Polling alone would be both late and wrong — a transcript cannot record an
 * approval prompt. Hooks alone would miss every session that started before
 * they were installed. The monitor runs both: poll for coverage, hooks for
 * precision and immediacy, with a hook arrival kicking an out-of-band refresh
 * so a blocked agent reaches Telegram in about a second rather than twenty.
 */
export { DETACHED_BRANCH };

export class FleetMonitor {
  private readonly deps: FleetMonitorDependencies;
  private readonly pollIntervalMs: number;
  private readonly idlePollIntervalMs: number;
  private readonly idleAfterMs: number;
  /** The last time a reader asked, or a watcher or hook fired; the poll backs off after `idleAfterMs` of none. */
  private lastActivityAt: number;
  private lastRefreshAt = 0;
  private readonly hookDebounceMs: number;
  private readonly snapshotTtlMs: number;
  private readonly contextPressurePercent: number;
  private readonly codexQuotaWarnPercent: number;
  private readonly now: () => number;
  private readonly watchSpecs: () => WatchSpec[];
  private readonly watchDelayMs: number;
  private readonly watchMinGapMs: number;
  private readonly stopFollowUpsMs: number[];
  private readonly timers: Timers;
  private readonly watchDeps: WatchDeps;
  private watcher: WatchHandle | null = null;
  private watchCoalescer: Coalescer | null = null;
  private readonly followUpTimers = new Set<unknown>();
  /** What a finished session's last message asked, read once per `key|lastActivityAt`. */
  private readonly asksCache = new Map<string, { asks: string | null; at: number }>();

  /** Latest hook report per agent session id. */
  private readonly hookEvents = new Map<string, HookEvent>();
  private readonly listeners = new Set<(snapshot: FleetSnapshot) => void>();
  /** Needs-you notices the daemon decided (01.5a), published on `/state`; the first refresh is the silent baseline. */
  readonly notices = new NoticeLog();
  private readonly pushListeners = new Set<(items: AttentionItem[]) => void>();

  private latest: FleetSnapshot = {
    sessions: [],
    active: [],
    attention: [],
    generatedAt: new Date(0).toISOString(),
    codexUsage: null,
  };
  /** A plain event for something that has no FleetSession to attach to. */
  private readonly quotaListeners = new Set<(usage: CodexUsage, window: "primary" | "secondary") => void>();
  private pollTimer: NodeJS.Timeout | null = null;
  private hookTimer: NodeJS.Timeout | null = null;
  private refreshing = false;
  private refreshQueued = false;
  private stopped = false;
  private started = false;

  private readonly backgroundWork = new BackgroundWorkReader();
  /** The refresh as declared stages with their ordering (snapshot-stages.ts). */
  private readonly stages: Stage[];

  constructor(deps: FleetMonitorDependencies, options: FleetMonitorOptions = {}) {
    this.deps = deps;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.idlePollIntervalMs = options.idlePollIntervalMs ?? DEFAULT_IDLE_POLL_INTERVAL_MS;
    this.idleAfterMs = options.idleAfterMs ?? DEFAULT_IDLE_AFTER_MS;
    this.hookDebounceMs = options.hookDebounceMs ?? DEFAULT_HOOK_DEBOUNCE_MS;
    this.snapshotTtlMs = options.snapshotTtlMs ?? DEFAULT_SNAPSHOT_TTL_MS;
    this.contextPressurePercent = options.contextPressurePercent ?? DEFAULT_CONTEXT_PRESSURE_PERCENT;
    this.codexQuotaWarnPercent = options.codexQuotaWarnPercent ?? DEFAULT_CODEX_QUOTA_WARN_PERCENT;
    this.now = options.now ?? Date.now;
    this.lastActivityAt = this.now();
    const watch = options.watch ?? [];
    this.watchSpecs = typeof watch === "function" ? watch : () => watch;
    this.watchDelayMs = options.watchDelayMs ?? DEFAULT_WATCH_DELAY_MS;
    this.watchMinGapMs = options.watchMinGapMs ?? DEFAULT_WATCH_MIN_GAP_MS;
    this.stopFollowUpsMs = options.stopFollowUpsMs ?? DEFAULT_STOP_FOLLOW_UPS_MS;
    this.timers = options.timers ?? realTimers;
    this.watchDeps = options.watchDeps ?? realWatchDeps;
    this.stages = buildSnapshotStages({
      deps: this.deps,
      now: () => this.now(),
      hookEvents: this.hookEvents,
      backgroundWork: this.backgroundWork,
      asksCache: this.asksCache,
      contextPressurePercent: this.contextPressurePercent,
      snapshotTtlMs: this.snapshotTtlMs,
      widenFinishes: () => this.widenFinishes?.(),
      nativeDucklings: () => this.nativeDucklings(),
      emitPush: (items) => this.emitPush(items),
      checkQuotaAlerts: (usage, observedAt) => this.checkQuotaAlerts(usage, observedAt),
    });
    validateStages(this.stages);
  }

  /** Whether any channel wants finishes from every agent, not only the host's. Absent: none does. */
  setWidenFinishes(widen: (() => boolean) | null): void {
    this.widenFinishes = widen;
  }

  private widenFinishes: (() => boolean) | null = null;

  /** Where a finished session's last message is read from, to tell whether it ends on a question. */
  setLastMessageSource(read: ((session: FleetSession) => string | null) | null): void {
    this.deps.lastMessage = read;
    this.asksCache.clear();
  }

  /** Where a Squeak chat's background helpers are read from (the session host); absent: none are shown. */
  setNativeDucklingsSource(read: (() => Promise<Map<string, FleetDucklings>>) | null): void {
    this.ducklingsSource = read;
  }

  private ducklingsSource: (() => Promise<Map<string, FleetDucklings>>) | null = null;

  private async nativeDucklings(): Promise<Map<string, FleetDucklings>> {
    try {
      return (await this.ducklingsSource?.()) ?? new Map();
    } catch {
      return new Map();
    }
  }

  get snapshot(): FleetSnapshot {
    return this.latest;
  }

  onSnapshot(listener: (snapshot: FleetSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onPush(listener: (items: AttentionItem[]) => void): () => void {
    this.pushListeners.add(listener);
    return () => this.pushListeners.delete(listener);
  }

  onQuotaAlert(listener: (usage: CodexUsage, window: "primary" | "secondary") => void): () => void {
    this.quotaListeners.add(listener);
    return () => this.quotaListeners.delete(listener);
  }

  start(): void {
    this.stopped = false;
    this.started = true;
    void this.refresh();
    this.lastActivityAt = this.now();
    this.pollTimer = setInterval(() => {
      if (this.backedOff()) return;
      void this.refresh();
    }, this.pollIntervalMs);
    this.pollTimer.unref?.();
    this.startWatching();
  }

  /** No reader, watcher or hook for `idleAfterMs`, and the slower idle poll is not yet due. */
  private backedOff(): boolean {
    if (this.idlePollIntervalMs <= this.pollIntervalMs) return false;
    const now = this.now();
    if (now - this.lastActivityAt < this.idleAfterMs) return false;
    // Ticks land on the base interval; half a tick of slack so the idle poll is not a tick late.
    return now - this.lastRefreshAt < this.idlePollIntervalMs - this.pollIntervalMs / 2;
  }

  /**
   * Someone read `/state`. Ends any back-off at once: a reader that arrives after a quiet spell gets a refresh now
   * rather than a snapshot up to `idlePollIntervalMs` old.
   */
  noteReader(): void {
    const now = this.now();
    const wasIdle = now - this.lastActivityAt >= this.idleAfterMs;
    this.lastActivityAt = now;
    if (wasIdle && this.started && !this.stopped && now - this.lastRefreshAt >= this.pollIntervalMs) {
      void this.refresh();
    }
  }

  /** A watched file changed: refresh soon, coalescing bursts. Safe to call any time. */
  requestRefresh(): void {
    this.lastActivityAt = this.now();
    this.watchCoalescer?.poke();
  }

  /** Reads the watch list again and watches that (after an add-on is turned on or off). No-op unless running. */
  rewatch(): void {
    if (this.stopped || !this.started) return;
    this.watcher?.close();
    this.watcher = null;
    this.watchCoalescer?.close();
    this.watchCoalescer = null;
    this.startWatching();
  }

  private startWatching(): void {
    const specs = this.watchSpecs();
    if (this.watcher || specs.length === 0) {
      return;
    }
    this.watchCoalescer = new Coalescer(() => void this.refresh(), {
      delayMs: this.watchDelayMs,
      minGapMs: this.watchMinGapMs,
      timers: this.timers,
    });
    this.watcher = watchFiles(specs, () => this.requestRefresh(), this.watchDeps);
  }

  stop(): void {
    this.stopped = true;
    this.watcher?.close();
    this.watcher = null;
    this.watchCoalescer?.close();
    this.watchCoalescer = null;
    for (const handle of this.followUpTimers) {
      this.timers.clearTimeout(handle);
    }
    this.followUpTimers.clear();
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.hookTimer) {
      clearTimeout(this.hookTimer);
      this.hookTimer = null;
    }
  }

  ingestHookEvent(event: HookEvent): void {
    if (!event.sessionId) {
      return;
    }

    if (isSessionEndEvent(event)) {
      this.hookEvents.delete(event.sessionId);
    } else {
      const existing = this.hookEvents.get(event.sessionId);
      // Out-of-order delivery is possible; never let an older report win.
      if (!existing || existing.receivedAt <= event.receivedAt) {
        this.hookEvents.set(event.sessionId, event);
      }
    }

    this.lastActivityAt = this.now();
    if (this.stopped) {
      return;
    }
    this.scheduleStopFollowUps(event);
    if (this.hookTimer) {
      return;
    }
    this.hookTimer = setTimeout(() => {
      this.hookTimer = null;
      void this.refresh();
    }, this.hookDebounceMs);
    this.hookTimer.unref?.();
  }

  /**
   * A Stop hook is instant, but the host writes the turn-end row and flips
   * its status a moment later — and while it still says working the hook is
   * rightly held (merge.ts). So look again shortly after, rather than waiting
   * for the next poll, so the finish lands as soon as the host lets it.
   */
  private scheduleStopFollowUps(event: HookEvent): void {
    if (stateFromHookEvent(event) !== "finished") {
      return;
    }
    const held = this.latest.sessions.some(
      (session) => session.agentSessionId === event.sessionId && session.hostState === "working",
    );
    if (!held) {
      return;
    }
    for (const delay of this.stopFollowUpsMs) {
      const handle = this.timers.setTimeout(() => {
        this.followUpTimers.delete(handle);
        if (!this.stopped) {
          void this.refresh();
        }
      }, delay);
      this.followUpTimers.add(handle);
    }
  }

  async refresh(): Promise<FleetSnapshot> {
    // Refreshes touch the database and shell out; overlapping them would only
    // produce two answers to the same question.
    if (this.refreshing) {
      this.refreshQueued = true;
      return this.latest;
    }

    this.refreshing = true;
    this.lastRefreshAt = this.now();
    try {
      const snapshot = await this.buildSnapshot();
      this.latest = snapshot;
      this.notices.observe(snapshot.active, this.now());
      this.emit(snapshot);
      return snapshot;
    } catch (error) {
      logger.warn("fleet refresh failed", { error: error instanceof Error ? error.message : String(error) });
      return this.latest;
    } finally {
      this.refreshing = false;
      if (this.refreshQueued && !this.stopped) {
        this.refreshQueued = false;
        void this.refresh();
      }
    }
  }

  private async buildSnapshot(): Promise<FleetSnapshot> {
    const context = newSnapshotContext();
    await runStages(this.stages, context);
    return context.snapshot as FleetSnapshot;
  }

  /**
   * Account-wide, so this has no FleetSession to attach an AttentionItem to —
   * it gets its own small push path rather than being forced into the
   * per-session model. Keyed on resetsAt so it fires once per reset cycle
   * rather than once per point of usage climbed.
   */
  private checkQuotaAlerts(usage: CodexUsage, observedAt: string): void {
    const windows: Array<["primary" | "secondary", typeof usage.primary]> = [
      ["primary", usage.primary],
      ["secondary", usage.secondary],
    ];
    for (const [name, window] of windows) {
      if (!window || window.usedPercent < this.codexQuotaWarnPercent) {
        continue;
      }
      const claimed = this.deps.store.claimQuotaAlert(name, window.resetsAt, observedAt);
      if (!claimed) {
        continue;
      }
      for (const listener of this.quotaListeners) {
        try {
          listener(usage, name);
        } catch (error) {
          logger.warn("fleet quota listener threw", {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
  }

  private emit(snapshot: FleetSnapshot): void {
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch (error) {
        logger.warn("fleet snapshot listener threw", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  private emitPush(items: AttentionItem[]): void {
    for (const listener of this.pushListeners) {
      try {
        listener(items);
      } catch (error) {
        logger.warn("fleet push listener threw", { error: error instanceof Error ? error.message : String(error) });
      }
    }
  }
}
