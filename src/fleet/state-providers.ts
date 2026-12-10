import { cloudEnabled } from "../cloud/enabled.js";
import { isUnclaimedHeadless } from "./active.js";
import { isLooping, isStalled } from "./attention.js";
import type { ClaudeLimits } from "./claude-limits.js";
import { deskGlanceOf, type RoomUnreadByPond } from "./desk-glance.js";
import { deriveDuckState } from "./duck-mood.js";
import { ducklingsRunning } from "./ducklings.js";
import type { FleetMonitor } from "./fleet-monitor.js";
import { classifySession } from "./notice-log.js";
import { pondStatusOf } from "./pond-status.js";
import type { ProjectGuess, ProjectInference } from "./project-inference.js";
import { distinctTitles, originLabel } from "./radar.js";
import { replyTargetFor } from "./reply-router.js";
import type { AwakeView } from "./runtime.js";
import type { StateProvider } from "./state-assembler.js";
import type { FleetSession } from "./types.js";
import { chatStatusWire } from "../shared/chat-status.js";
import type { PondBoardRowWire, PondMemoryWire, PondStreamWire } from "../shared/shapes.js";
import type { RailAddonWire } from "./rail-addons.js";

/**
 * The named providers of `/state` (spec 04, slice 04.7), each owning one slice, listed in wire key order: the clock,
 * the add-ons' fields, the ponds' streams and memory, the hosted cloud, the fleet's totals, usage, the machine
 * (awake) and the chats. A provider reads state and does no I/O beyond a cached read; surfaces only draw its answer.
 */

/** What the providers read. Late-bound ones are functions, so the daemon can set them after the runtime exists. */
export interface FleetStateSources {
  monitor: FleetMonitor;
  canReply: () => ((session: FleetSession) => boolean) | null;
  claudeLimits: () => ClaudeLimits | null;
  awake: () => AwakeView | null;
  /** Fields add-ons add (which are enabled, and what each reports). */
  stateFields?: (() => Record<string, unknown>) | undefined;
  pondStreams?: (() => Record<string, PondStreamWire[]>) | undefined;
  pondMemory?: (() => Record<string, PondMemoryWire>) | undefined;
  pondBoard?: (() => Record<string, PondBoardRowWire[]>) | undefined;
  /** Add-ons that have an icon on a Pond's rail (`/state.railAddons`). */
  railAddons?: (() => RailAddonWire[]) | undefined;
  roomUnread?: (() => RoomUnreadByPond) | undefined;
  hostReachable?: (() => boolean) | undefined;
  cloudHosted?: (() => unknown) | undefined;
  projects?: ProjectInference | null | undefined;
  pondIdOf?: ((session: FleetSession) => string | null) | null | undefined;
}

/** The providers of `/state`, in the order their keys appear on the wire. */
export function fleetStateProviders(sources: FleetStateSources): StateProvider[] {
  return [
    clockProvider(sources),
    addonsProvider(sources),
    pondsProvider(sources),
    cloudProvider(sources),
    fleetProvider(sources),
    usageProvider(sources),
    machineProvider(sources),
    chatsProvider(sources),
    deskGlanceProvider(sources),
  ];
}

/** When the snapshot behind this payload was taken. */
function clockProvider({ monitor }: FleetStateSources): StateProvider {
  return { name: "clock", provide: () => ({ generatedAt: monitor.snapshot.generatedAt }) };
}

/** What enabled add-ons report about themselves (src/addon-host.ts `stateFields`). */
function addonsProvider({ stateFields }: FleetStateSources): StateProvider {
  return { name: "addons", provide: () => ({ ...stateFields?.() }) };
}

/** Every Pond's Streams (11.3a) and unseen memory (10.3): plain reads of cached snapshots, each only when provided. */
function pondsProvider({ pondStreams, pondMemory, pondBoard, railAddons }: FleetStateSources): StateProvider {
  return {
    name: "ponds",
    provide: () => ({
      ...(pondStreams ? { pondStreams: pondStreams() } : {}),
      ...(pondMemory ? { pondMemory: pondMemory() } : {}),
      ...(pondBoard ? { pondBoard: pondBoard() } : {}),
      ...(railAddons ? { railAddons: railAddons() } : {}),
    }),
  };
}

/**
 * The hosted cloud's state; no `cloud` key when nothing hosts one. With the `cloud` switch off the key is `false`: the
 * one word every surface keys off to hide sign-in, sharing, devices and Cliq setup (surfaces decide nothing themselves).
 */
function cloudProvider({ cloudHosted }: FleetStateSources): StateProvider {
  return {
    name: "cloud",
    provide: () => {
      if (!cloudEnabled()) return { cloud: false };
      return cloudHosted ? { cloud: { hosted: cloudHosted() } } : {};
    },
  };
}

/** Totals across the fleet: tracked count, needs-you notices, running helpers, the duck's mood. */
function fleetProvider({ monitor }: FleetStateSources): StateProvider {
  return {
    name: "fleet",
    provide: () => {
      const snapshot = monitor.snapshot;
      return {
        trackedCount: snapshot.sessions.length,
        // Needs-you notices the daemon decided, newest first, bounded (notice-log.ts); the Mac switches to them in 01.8.
        notices: monitor.notices?.list(Date.now()) ?? [],
        // Background helpers running across the chats on screen, for the dashboard's figure.
        ducklingsRunning: ducklingsRunning(snapshot.active),
        duck: deriveDuckState(snapshot.active, snapshot.attention, Date.now()),
      };
    },
  };
}

/** Codex's quota and Claude Code's last plan-limit reading. */
function usageProvider({ monitor, claudeLimits }: FleetStateSources): StateProvider {
  return {
    name: "usage",
    provide: () => ({
      codexUsage: monitor.snapshot.codexUsage,
      // Claude Code's last plan-limit reading (utilization 0-1), with when it was
      // seen; null until one has been. Refreshed only by the owner's request.
      claudeLimits: claudeLimits() ?? null,
    }),
  };
}

/** The awake session (start, end time), for the menu bar; keepAwake is its on/off. Present only when the daemon runs them. */
function machineProvider({ awake }: FleetStateSources): StateProvider {
  return {
    name: "machine",
    provide: () => {
      const view = awake();
      if (!view) return {};
      return {
        keepAwake: view.state !== null,
        awake: view.state,
        awakeLidReady: view.lidReady,
        // How the last session ended, so a surface can say "ended: battery at 9%".
        awakeLastEnd: view.lastEnd,
        // What a closed lid does, and whether it is doing it now.
        awakeLidActions: view.lidActions,
        ...(view.openActions ? { awakeOpenActions: view.openActions } : {}),
        awakeLidClosedNow: view.lidClosedNow,
        // Sleep disabled with no session to show it, and what to do about it.
        awakeSleepProblem: view.sleepProblem ?? null,
        ...(view.rules ? { awakeRules: view.rules } : {}),
        ...(view.hotspot ? { hotspot: view.hotspot } : {}),
        ...(view.heat ? { heat: view.heat } : {}),
        ...(view.power ? { power: view.power } : {}),
        ...(view.sendDefault ? { sendDefault: view.sendDefault } : {}),
      };
    },
  };
}

/** How many non-active sessions the hub offers to reopen, newest first. */
const MAX_OTHER_SESSIONS = 80;
/** How many archived threads `/state` lists, newest archived first. */
const MAX_ARCHIVED_SESSIONS = 500;

/** The chat lists: active, per-pond status, the hub's others, the archive, and what needs you. */
function chatsProvider({ monitor, canReply, projects, pondIdOf }: FleetStateSources): StateProvider {
  return {
    name: "chats",
    provide: () => {
      const snapshot = monitor.snapshot;
      const reply = canReply();
      const titles = distinctTitles(snapshot.active);
      const activeKeys = new Set(snapshot.active.map((session) => session.key));
      // Everything still tracked but not on the active screen — the user's older
      // The host/Claude/Codex sessions, so the hub can reopen them. Dead
      // worktrees (retired) are dropped; the rest come newest-first.
      const others = snapshot.sessions
        .filter((session) => !activeKeys.has(session.key) && !session.retired && !isUnclaimedHeadless(session))
        .sort((a, b) => Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt))
        .slice(0, MAX_OTHER_SESSIONS);
      const archivedSessions = snapshot.sessions
        .filter((session) => session.archivedAt !== undefined)
        .sort((a, b) => Date.parse(b.archivedAt ?? "") - Date.parse(a.archivedAt ?? ""))
        .slice(0, MAX_ARCHIVED_SESSIONS);
      return {
        active: snapshot.active.map((session) =>
          serializeSession(
            session,
            reply,
            titles.get(session.key) ?? null,
            projects?.infer(session) ?? null,
            pondIdOf?.(session) ?? null,
          ),
        ),
        // One rollup per pond (working / needs_you / error / idle, with counts), for every surface to draw alike.
        ...(pondIdOf ? { pondStatus: pondStatusOf(snapshot.active, pondIdOf) } : {}),
        others: others.map((session) =>
          serializeSession(session, reply, null, projects?.infer(session) ?? null, pondIdOf?.(session) ?? null),
        ),
        // Threads archived in Squeak (hidden in Squeak only), newest archived first: off `active`, `others`, attention and
        // pushes; the Mac's Archived page lists them. A Squeak chat's archive is the session host's, so none here.
        archived: archivedSessions.map((session) =>
          serializeSession(session, reply, null, projects?.infer(session) ?? null, pondIdOf?.(session) ?? null),
        ),
        attention: snapshot.attention.map((item) => ({
          key: item.session.key,
          kind: item.kind,
          since: item.since,
        })),
      };
    },
  };
}

/** The menu bar popout's and the floating duck's data: needs you, working by Pond, Rooms, the mood (desk-glance.ts). */
function deskGlanceProvider({ monitor, pondIdOf, roomUnread, hostReachable }: FleetStateSources): StateProvider {
  return {
    name: "deskGlance",
    provide: () => ({
      deskGlance: deskGlanceOf({
        active: monitor.snapshot.active,
        attention: monitor.snapshot.attention,
        nowMs: Date.now(),
        pondIdOf,
        rooms: roomUnread?.() ?? {},
        hostReachable: hostReachable?.() ?? true,
      }),
    }),
  };
}

/** Everything a surface needs to draw and address one session row. */
function serializeSession(
  session: FleetSession,
  canReply: ((session: FleetSession) => boolean) | null,
  distinctTitle: string | null,
  project: ProjectGuess | null = null,
  pondId: string | null = null,
): unknown {
  const nowMs = Date.now();
  const stalled = isStalled(session, nowMs);
  return {
    key: session.key,
    // The directory id of the pond it is in (the one placement the phone view uses); absent = Other.
    ...(pondId ? { pondId } : {}),
    // Which project (pond) it belongs to and why (project-inference.ts); absent when none.
    ...(project ? { projectId: project.projectId, projectSource: project.projectSource } : {}),
    agent: session.agent,
    origin: session.origin,
    /** How the surfaces name the origin; null for a host app's chat (the host's label is `source`). */
    originLabel: originLabel(session),
    /** Which collapsible group a reopenable session belongs under. */
    source: sourceOf(session),
    state: session.state,
    title: session.title,
    repoName: session.repoName,
    branch: session.branch,
    // Ducks own their branch: the duck behind the chat and how the cards name it (absent for a plain chat).
    ...(session.duckId ? { duckId: session.duckId } : {}),
    ...(session.duckName ? { duckName: session.duckName } : {}),
    ...(session.duckClosed ? { duckClosed: session.duckClosed } : {}),
    ...(session.onMain ? { onMain: true as const } : {}),
    ...(session.errorSeenAt ? { errorSeenAt: session.errorSeenAt } : {}),
    cwd: session.cwd,
    detail: session.detail,
    /**
     * The question a finished session's last message closes on ("Want me to open a PR?"), else null.
     * Present means the agent is waiting on an answer: surfaces count it as needing you. State stays
     * `finished`, so a reply is allowed (a blocked host chat refuses one).
     */
    asks: session.asks ?? null,
    lastActivityAt: session.lastActivityAt,
    contextPercent: session.contextPercent,
    // What the chat runs, named here so no surface formats it; absent when the host does not say.
    ...(session.model ? { model: session.model } : {}),
    ...(session.effort ? { effort: session.effort } : {}),
    ...(session.fast ? { fast: true } : {}),
    // The same as the host stores them, for the Mac app's model picker.
    ...(session.modelId ? { modelId: session.modelId } : {}),
    ...(session.effortId ? { effortId: session.effortId } : {}),
    // The one rule (`shared/chat-status.ts`), beside the old fields; the daemon's clock only.
    chatStatus: chatStatusWire(classifySession(session, nowMs)),
    // Working with no word from the model for long enough that it seems stuck (attention.ts decides).
    ...(stalled && session.waitingSince
      ? { stalled: { on: session.waitingOn === "api" ? "api" : "model", since: session.waitingSince } }
      : {}),
    // Repeating the same failing step (looping.ts): the step's label and how many times, for the Mac's row and button.
    ...(isLooping(session) && session.looping ? { looping: session.looping } : {}),
    // The host says `waiting`: the turn ended and background work it started is alive (still `working`); the Mac's quiet loader.
    // Both names, same value: the old `conductor*` ones stay for the Mac, web and iPhone decoders (06.1a).
    ...(session.hostWaiting && session.state === "working" ? { hostWaiting: true, conductorWaiting: true } : {}),
    // A Squeak chat's background helpers (the chat itself is ready, not working); absent when none.
    ...(session.ducklings && session.ducklings.items.length > 0 ? { ducklings: session.ducklings } : {}),
    // Working only through its helpers (its turn ended, or Claude waits on a foreground duckling): no Working line, no Stop.
    ...(session.backgroundOnly && session.state === "working" ? { backgroundOnly: true } : {}),
    alive: session.alive,
    // Archived in Squeak (archived-sessions.ts): when; absent for a thread in the lists.
    ...(session.archivedAt ? { archived: true, archivedAt: session.archivedAt } : {}),
    /** A Squeak-native chat's open request (id, kind, summary), for the Mac app's approval cards; absent otherwise. */
    ...(session.nativeRequest ? { nativeRequest: session.nativeRequest } : {}),
    hostSessionId: session.hostSessionId,
    hostWorkspaceId: session.hostWorkspaceId ?? null,
    conductorSessionId: session.hostSessionId,
    conductorWorkspaceId: session.hostWorkspaceId ?? null,
    /**
     * What the window addresses a reply or message read to: the host
     * chat (works even when idle, now that replies go through the local
     * relay), or the fleet key of a terminal agent it can type into; null
     * when neither applies.
     */
    replyTarget: session.hostSessionId ? session.hostSessionId : canReply?.(session) ? replyTargetFor(session) : null,
    distinctTitle,
    git: session.git,
    costUsd: session.costUsd,
  };
}

/** The hub groups reopenable sessions by where they live. */
function sourceOf(session: FleetSession): string {
  if (session.hostId) return session.rules?.label ?? session.hostId;
  if (session.origin === "squeak") return "Squeak";
  if (session.agent === "codex") return "Codex";
  if (session.agent === "claude") return "Claude";
  return "Other";
}
