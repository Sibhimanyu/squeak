import { logger } from "../utils/logger.js";
import { newestFirst, selectActiveSessions } from "./active.js";
import {
  classifyAttentions,
  PUSH_FINISH_WITHIN_MS,
  PUSH_KINDS,
  scoreAttention,
  shouldPush,
  sortAttention,
} from "./attention.js";
import { applySpawnNesting, retireTempRuns } from "./spawn-parents.js";
import { attachDucklings, holdForBackgroundTasks } from "./ducklings.js";
import { applyHookEvents, applyLiveness, mergeObservations } from "./merge.js";
import { decisionQuestion } from "./choices.js";
import { workFolder } from "./session-folder.js";
import type { BackgroundWorkReader } from "./background-work.js";
import type { FleetMonitorDependencies, FleetSnapshot } from "./fleet-monitor.js";
import type { GitState } from "./git-state.js";
import type { LiveAgentProcess } from "./process-table.js";
import type { AttentionItem, FleetDucklings, FleetSession, HookEvent, ObservedSession } from "./types.js";
import type { FleetObserver } from "../addons.js";
import type { CodexUsage } from "../usage/codex-usage.js";

/**
 * The stages of one `FleetMonitor` refresh, declared with the stages each needs to have run before it (05.14).
 * The order below is the order they run in; `validateStages` refuses a list where a `needs` names a stage that is
 * not earlier, so an ordering requirement that used to live in a comment now fails at construction.
 */

/** What a finished session's last message asked, read once per `key|lastActivityAt`. */
export type AsksCache = Map<string, { asks: string | null; at: number }>;

/** What a stage may use of the monitor: its dependencies, clock and per-monitor memory. */
export interface StageHost {
  readonly deps: FleetMonitorDependencies;
  now(): number;
  readonly hookEvents: Map<string, HookEvent>;
  readonly backgroundWork: BackgroundWorkReader;
  readonly asksCache: AsksCache;
  readonly contextPressurePercent: number;
  readonly snapshotTtlMs: number;
  /** Whether any channel wants finishes from every agent; absent: none does. */
  widenFinishes(): boolean | undefined;
  nativeDucklings(): Promise<Map<string, FleetDucklings>>;
  emitPush(items: AttentionItem[]): void;
  checkQuotaAlerts(usage: CodexUsage, observedAt: string): void;
}

type Remap = (item: AttentionItem) => AttentionItem;
interface Enriched {
  sessions: FleetSession[];
  remap: Remap;
}

/** What the stages read and write: the rows as they are enriched, then the pieces of the snapshot. */
export interface SnapshotContext {
  observedAt: string;
  hostObservers: FleetObserver[];
  observations: ObservedSession[];
  processes: LiveAgentProcess[];
  ducklings: Map<string, FleetDucklings>;
  sessions: FleetSession[];
  attention: AttentionItem[];
  pushes: AttentionItem[];
  activeKeys: Set<string>;
  gitEnriched: Enriched;
  enriched: Enriched;
  codexUsage: CodexUsage | null;
  snapshot: FleetSnapshot | null;
}

export interface Stage {
  name: string;
  /** Names of stages that must run before this one (each must be EARLIER in the list). */
  needs?: string[];
  run(context: SnapshotContext): void | Promise<void>;
}

export function newSnapshotContext(): SnapshotContext {
  const identity: Enriched = { sessions: [], remap: (item) => item };
  return {
    observedAt: "",
    hostObservers: [],
    observations: [],
    processes: [],
    ducklings: new Map(),
    sessions: [],
    attention: [],
    pushes: [],
    activeKeys: new Set(),
    gitEnriched: identity,
    enriched: identity,
    codexUsage: null,
    snapshot: null,
  };
}

/** Throws unless every stage name is unique and every `needs` entry names an earlier stage. */
export function validateStages(stages: readonly Stage[]): void {
  const seen = new Set<string>();
  for (const stage of stages) {
    if (seen.has(stage.name)) {
      throw new Error(`fleet stage "${stage.name}" is declared twice`);
    }
    for (const need of stage.needs ?? []) {
      if (!seen.has(need)) {
        throw new Error(`fleet stage "${stage.name}" needs "${need}", which is not an earlier stage`);
      }
    }
    seen.add(stage.name);
  }
}

/** Runs the stages in list order over one context (validate the list once, at construction). */
export async function runStages(stages: readonly Stage[], context: SnapshotContext): Promise<void> {
  for (const stage of stages) {
    await stage.run(context);
  }
}

/** What a session whose checkout is on a detached HEAD shows in place of a branch. */
export const DETACHED_BRANCH = "detached";

/** A finished session is read for a closing question only this long: older ones are not waiting on you. */
const ASKS_WINDOW_MS = 24 * 60 * 60 * 1000;
/** A message not readable yet (a transcript still flushing) is looked at again after this. */
const ASKS_RETRY_MS = 5_000;

/** The refresh, in the order it runs. Each `needs` is an ordering requirement, checked by `validateStages`. */
export function buildSnapshotStages(host: StageHost): Stage[] {
  return [
    {
      name: "observe",
      run: (ctx) => {
        ctx.observedAt = new Date(host.now()).toISOString();
        ctx.hostObservers = host.deps.observers?.() ?? [];
        ctx.observations = observeAll(host, ctx.hostObservers);
      },
    },
    {
      name: "read-processes",
      run: async (ctx) => {
        ctx.processes = (await host.deps.liveness?.observe()) ?? [];
        ctx.ducklings = await host.nativeDucklings();
      },
    },
    { name: "merge", needs: ["observe"], run: (ctx) => void (ctx.sessions = mergeObservations(ctx.observations)) },
    {
      name: "resolve-host",
      needs: ["merge", "read-processes"],
      run: (ctx) => void (ctx.sessions = resolveHostSessions(host, ctx.sessions, ctx.hostObservers, ctx.ducklings)),
    },
    {
      name: "hook-events",
      needs: ["resolve-host"],
      run: (ctx) => void (ctx.sessions = applyHookEvents(ctx.sessions, host.hookEvents)),
    },
    {
      name: "nest-spawned",
      needs: ["hook-events"],
      run: (ctx) => void (ctx.sessions = nestSpawned(host, ctx.sessions)),
    },
    {
      // Matches each row to a live process and sets `alive`.
      name: "alive",
      needs: ["nest-spawned", "read-processes"],
      run: (ctx) => void (ctx.sessions = applyLiveness(ctx.sessions, ctx.processes)),
    },
    {
      name: "hold-terminal-helpers",
      needs: ["alive"],
      run: (ctx) => void (ctx.sessions = holdTerminalHelpers(host, ctx.sessions)),
    },
    {
      // A throwaway run in a temp folder with no live process: only knowable once `alive` is set.
      name: "retire-temp",
      needs: ["alive", "hold-terminal-helpers"],
      run: (ctx) => void (ctx.sessions = retireTemp(host, ctx.sessions)),
    },
    {
      name: "archived",
      needs: ["retire-temp"],
      run: (ctx) => void (ctx.sessions = applyArchived(host, ctx.sessions)),
    },
    {
      name: "annotate",
      needs: ["archived"],
      run: (ctx) => void (ctx.sessions = annotateSessions(host, ctx.sessions)),
    },
    {
      name: "asks",
      needs: ["annotate"],
      run: (ctx) => void (ctx.sessions = annotateAsks(host, ctx.sessions)),
    },
    { name: "attention", needs: ["asks"], run: (ctx) => classifyAndRecord(host, ctx) },
    {
      name: "prune-snapshots",
      needs: ["attention"],
      run: (ctx) => {
        const seenKeys = new Set(ctx.sessions.map((session) => session.key));
        host.deps.store.pruneSnapshots(seenKeys, new Date(host.now() - host.snapshotTtlMs).toISOString());
      },
    },
    {
      // Read git last and only for the sessions that will be rendered; push cards are worth more with a diffstat.
      name: "git",
      needs: ["attention", "prune-snapshots"],
      run: async (ctx) => void (ctx.gitEnriched = await attachGitState(host, ctx.sessions, ctx.attention)),
    },
    {
      name: "cost",
      needs: ["git"],
      run: (ctx) =>
        void (ctx.enriched = attachClaudeCost(
          host,
          ctx.gitEnriched.sessions,
          ctx.attention.map((item) => ctx.gitEnriched.remap(item)),
        )),
    },
    {
      name: "push",
      needs: ["cost"],
      run: (ctx) => {
        if (ctx.pushes.length > 0) {
          host.emitPush(sortAttention(ctx.pushes.map((item) => ctx.enriched.remap(ctx.gitEnriched.remap(item)))));
        }
      },
    },
    {
      name: "quota",
      run: (ctx) => {
        ctx.codexUsage = readCodexUsage(host);
        if (ctx.codexUsage) {
          host.checkQuotaAlerts(ctx.codexUsage, ctx.observedAt);
        }
      },
    },
    {
      name: "assemble",
      needs: ["cost", "quota"],
      run: (ctx) => {
        ctx.snapshot = {
          sessions: ctx.enriched.sessions,
          active: newestFirst(ctx.enriched.sessions.filter((session) => ctx.activeKeys.has(session.key))),
          attention: sortAttention(ctx.attention.map((item) => ctx.enriched.remap(ctx.gitEnriched.remap(item)))),
          generatedAt: ctx.observedAt,
          codexUsage: ctx.codexUsage,
        };
      },
    },
  ];
}

function observeAll(host: StageHost, hostObservers: FleetObserver[]): ObservedSession[] {
  const owned: ObservedSession[] = [
    ...hostObservers.flatMap((observer) => safeObserve(() => observer.observe(), observer.source)),
    ...safeObserve(() => host.deps.native?.observe() ?? [], "squeak-native"),
  ];
  // Claimed mode: the transcript of a chat something else already names, unless an enabled external add-on's
  // full scan has read it (those rows carry the same sources).
  const claimed = (agent: "claude" | "codex", source: string): Set<string> => {
    const scanned = new Set(owned.filter((row) => row.source === source).map((row) => row.agentSessionId));
    return new Set(
      owned
        .filter((row) => row.agent === agent && row.agentSessionId && !scanned.has(row.agentSessionId))
        .map((row) => row.agentSessionId as string),
    );
  };
  return [
    ...owned,
    ...safeObserve(
      () => host.deps.claude.observe({ ids: claimed("claude", "claude-transcript") }),
      "claude-transcript",
    ),
    ...safeObserve(() => host.deps.codex.observe({ ids: claimed("codex", "codex-rollout") }), "codex-rollout"),
  ];
}

/** One broken observer must not blind the other three. */
function safeObserve(read: () => ObservedSession[], name: string): ObservedSession[] {
  try {
    return read();
  } catch (error) {
    logger.warn("fleet observer failed", {
      observer: name,
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
}

/**
 * A host settles its own sessions after the merge (its observer's `resolve`): a chat the host calls `waiting`
 * whose only background work is an old shell is finished. Background work is read only when asked for.
 * A Squeak chat gets its helpers from the session host.
 */
function resolveHostSessions(
  host: StageHost,
  sessions: FleetSession[],
  observers: FleetObserver[],
  ducklings: Map<string, FleetDucklings>,
): FleetSession[] {
  const resolvers = observers.filter((observer) => observer.resolve && observer.hostId);
  const nowMs = host.now();
  const context = {
    nowMs,
    backgroundTasks: (session: FleetSession) =>
      session.transcriptPath ? host.backgroundWork.read(session.transcriptPath, nowMs) : [],
  };
  return sessions.map((session) => {
    const resolver = session.hostId ? resolvers.find((observer) => observer.hostId === session.hostId) : undefined;
    const settled = resolver?.resolve ? resolver.resolve(session, context) : session;
    // A Squeak-run chat's helpers ride along; its turn ended, so it stays what the host says (ready).
    return settled.origin === "squeak" ? attachDucklings(settled, ducklings.get(settled.sourceId), nowMs) : settled;
  });
}

/** A terminal Claude chat with a live process and background workers still running is working, not finished. */
function holdTerminalHelpers(host: StageHost, sessions: FleetSession[]): FleetSession[] {
  const nowMs = host.now();
  return sessions.map((session) =>
    session.agent === "claude" &&
    !session.hostId &&
    session.origin !== "squeak" &&
    session.alive &&
    session.transcriptPath &&
    (session.state === "finished" || session.state === "idle")
      ? holdForBackgroundTasks(session, host.backgroundWork.read(session.transcriptPath, nowMs), nowMs)
      : session,
  );
}

function nestSpawned(host: StageHost, sessions: FleetSession[]): FleetSession[] {
  const parents = host.deps.spawnParents;
  return parents
    ? applySpawnNesting(sessions, {
        parentCwdOf: (id) => parents.parentCwdOf(id),
        hideStray: Boolean(host.deps.native),
      })
    : sessions;
}

/** After liveness (`alive` is set there): a throwaway run in a temp folder, with or without spawn parents or the native observer. */
function retireTemp(host: StageHost, sessions: FleetSession[]): FleetSession[] {
  const parents = host.deps.spawnParents;
  return retireTempRuns(sessions, parents ? (id) => parents.parentCwdOf(id) : undefined);
}

function applyArchived(host: StageHost, sessions: FleetSession[]): FleetSession[] {
  return host.deps.archived ? host.deps.archived.apply(sessions) : sessions;
}

function annotateSessions(host: StageHost, sessions: FleetSession[]): FleetSession[] {
  if (!host.deps.annotator) {
    return sessions;
  }
  try {
    return host.deps.annotator.annotate(sessions);
  } catch (error) {
    logger.warn("fleet session annotation failed", { error: error instanceof Error ? error.message : String(error) });
    return sessions;
  }
}

/**
 * Marks a finished session whose last message closes on a question for the person. Only finished, open
 * sessions touched in the last day are read, once per change, so a long list of old chats costs nothing.
 */
function annotateAsks(host: StageHost, sessions: FleetSession[]): FleetSession[] {
  const read = host.deps.lastMessage;
  if (!read) {
    return sessions;
  }
  const nowMs = host.now();
  const live = new Set<string>();
  const result = sessions.map((session) => {
    if (
      session.state !== "finished" ||
      session.retired ||
      nowMs - Date.parse(session.lastActivityAt) > ASKS_WINDOW_MS
    ) {
      return session;
    }
    const cacheKey = `${session.key}|${session.lastActivityAt}`;
    live.add(cacheKey);
    let entry = host.asksCache.get(cacheKey);
    // A just-ended turn may not be readable yet (a transcript still flushing): look again for a minute.
    if (
      entry?.asks === null &&
      nowMs - entry.at >= ASKS_RETRY_MS &&
      nowMs - Date.parse(session.lastActivityAt) < 60_000
    ) {
      entry = undefined;
    }
    if (!entry) {
      let asks: string | null = null;
      try {
        asks = decisionQuestion(read(session));
      } catch (error) {
        logger.debug("fleet last message read failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      entry = { asks, at: nowMs };
      host.asksCache.set(cacheKey, entry);
    }
    return entry.asks ? { ...session, asks: entry.asks } : session;
  });
  for (const key of [...host.asksCache.keys()]) {
    if (!live.has(key)) {
      host.asksCache.delete(key);
    }
  }
  return result;
}

/** Records every session's state, then classifies and pushes for the active few. */
function classifyAndRecord(host: StageHost, ctx: SnapshotContext): void {
  const { sessions, observedAt, attention, pushes } = ctx;
  // Everything is still tracked, so a session waking up is noticed — but
  // only the active few can ask for attention or reach a screen.
  ctx.activeKeys = new Set(selectActiveSessions(sessions, host.now()).map((session) => session.key));
  const activeKeys = ctx.activeKeys;

  for (const session of sessions) {
    const recorded = host.deps.store.recordState({
      sessionKey: session.key,
      state: session.state,
      lastActivityAt: session.lastActivityAt,
      observedAt,
    });

    if (!activeKeys.has(session.key)) {
      continue;
    }

    const kinds = classifyAttentions(session, host.contextPressurePercent, host.now());
    if (kinds.length === 0) {
      continue;
    }

    const review = host.deps.store.getReview(session.key);
    if (review?.snoozedUntil && review.snoozedUntil > observedAt) {
      continue;
    }

    for (const kind of kinds) {
      // A stall is timed from the last thing the agent wrote, so each stall
      // is its own episode (one card each), not the whole working stretch.
      // A workflow's call is its own episode too: picking a story and then
      // being asked for a look is two pages, even if no refresh saw the
      // director working in between.
      const since =
        kind === "stalled"
          ? (session.waitingSince ?? recorded.stateEnteredAt)
          : kind === "looping" && session.looping
            ? session.looping.since || recorded.stateEnteredAt
            : kind === "blocked_question" && session.workflow
              ? session.workflow.since
              : recorded.stateEnteredAt;
      const item: AttentionItem = {
        session,
        kind,
        since,
        score: scoreAttention({ kind, since, session, now: host.now() }),
      };
      attention.push(item);

      // D2: only genuinely blocked sessions interrupt. Everything else waits
      // on the radar, where it costs the user nothing to not look.
      // A channel set to "every finish" widens it; each channel then applies its own settings (notify-settings.ts).
      const wide =
        PUSH_KINDS.has(kind) &&
        (kind === "finished_unreviewed" || kind === "asked_question") &&
        host.widenFinishes() === true;
      if (!(wide || shouldPush(kind, session)) || isMuted(host, session, observedAt)) {
        continue;
      }
      // Active for a day, but a finish is news only for a few minutes.
      if (
        (kind === "finished_unreviewed" || kind === "asked_question") &&
        host.now() - Date.parse(session.lastActivityAt) >= PUSH_FINISH_WITHIN_MS
      ) {
        continue;
      }
      const claimed = host.deps.store.claimNotification({
        sessionKey: session.key,
        kind,
        stateEnteredAt: since,
        notifiedAt: observedAt,
      });
      if (claimed) {
        pushes.push(item);
      }
    }
  }
}

function isMuted(host: StageHost, session: FleetSession, atIso: string): boolean {
  if (host.deps.store.isMuted("*", atIso)) {
    return true;
  }
  return session.repoName ? host.deps.store.isMuted(session.repoName, atIso) : false;
}

function readCodexUsage(host: StageHost): CodexUsage | null {
  if (!host.deps.codexUsage) {
    return null;
  }
  try {
    return host.deps.codexUsage.read();
  } catch (error) {
    logger.warn("fleet codex usage read failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/**
 * Attach working-tree state to the sessions a human is about to look at.
 *
 * Deliberately not every session: git is the most expensive thing here, and
 * the twenty idle sessions that never reach the radar would pay for nothing.
 */
async function attachGitState(
  host: StageHost,
  sessions: FleetSession[],
  attention: AttentionItem[],
): Promise<Enriched> {
  const identity = {
    sessions,
    remap: (item: AttentionItem): AttentionItem => item,
  };
  if (!host.deps.git) {
    return identity;
  }

  const wanted = new Set(attention.map((item) => item.session.key));
  for (const session of selectActiveSessions(sessions, host.now())) {
    wanted.add(session.key);
  }
  if (wanted.size === 0) {
    return identity;
  }

  const targets = new Map<string, string | null>();
  for (const session of sessions) {
    const folder = workFolder(session);
    if (wanted.has(session.key) && folder) {
      // Two sessions in one workspace share a working tree; read it once.
      targets.set(folder, targets.get(folder) ?? session.baseRef);
    }
  }
  if (targets.size === 0) {
    return identity;
  }

  let states: Map<string, GitState>;
  try {
    states = await host.deps.git.read(
      Array.from(targets, ([dir, baseRef]) => ({ dir, ...(baseRef ? { baseRef } : {}) })),
    );
  } catch (error) {
    logger.warn("fleet git read failed", { error: error instanceof Error ? error.message : String(error) });
    return identity;
  }

  const byKey = new Map<string, FleetSession>();
  const next = sessions.map((session) => {
    const folder = workFolder(session);
    const state = wanted.has(session.key) && folder ? (states.get(folder) ?? null) : null;
    // A transcript's "HEAD" is not a branch: the repo's own answer is, and when it has none the checkout is detached.
    const branch = state && session.branch === "HEAD" ? (state.branch ?? DETACHED_BRANCH) : session.branch;
    const updated = state ? { ...session, git: state, branch } : session;
    byKey.set(session.key, updated);
    return updated;
  });

  return {
    sessions: next,
    remap: (item) => {
      const session = byKey.get(item.session.key);
      return session ? { ...item, session } : item;
    },
  };
}

/**
 * Fills in a session's cost when Claude Code never reported one itself —
 * the common case for anything the host drives. Reading a whole transcript
 * to sum it is real work, so this runs only for the sessions about to be
 * rendered, the same discipline attachGitState uses.
 */
function attachClaudeCost(host: StageHost, sessions: FleetSession[], attention: AttentionItem[]): Enriched {
  const identity = { sessions, remap: (item: AttentionItem): AttentionItem => item };
  if (!host.deps.claudeCost) {
    return identity;
  }

  const wanted = new Set(attention.map((item) => item.session.key));
  for (const session of selectActiveSessions(sessions, host.now())) {
    wanted.add(session.key);
  }
  if (wanted.size === 0) {
    return identity;
  }

  const byKey = new Map<string, FleetSession>();
  const next = sessions.map((session) => {
    if (!wanted.has(session.key) || session.agent !== "claude" || !session.transcriptPath) {
      byKey.set(session.key, session);
      return session;
    }
    let costUsd: number | null;
    try {
      costUsd = host.deps.claudeCost!.read(session.transcriptPath, session.costUsd);
    } catch (error) {
      logger.warn("fleet claude cost read failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      costUsd = session.costUsd;
    }
    const updated = costUsd === session.costUsd ? session : { ...session, costUsd };
    byKey.set(session.key, updated);
    return updated;
  });

  return {
    sessions: next,
    remap: (item) => {
      const session = byKey.get(item.session.key);
      return session ? { ...item, session } : item;
    },
  };
}
