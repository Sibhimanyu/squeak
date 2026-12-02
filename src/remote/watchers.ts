// Watchers: the pond thread list, Room and open member thread a phone has open (each written sealed into `live`
// while it is open, deleted when it leaves), and the presence/commands/devreqs streams. Bodies are the bridge's own
// methods moved verbatim (`this` is the bridge, typed as `WatchersHost`). Must not write anything a phone did not ask to see.
import { isUnclaimedHeadless } from "../fleet/active.js";
import { logger } from "../utils/logger.js";
import { chatTitle, sessionLabel } from "../fleet/radar.js";
import type { FleetSession } from "../fleet/types.js";
import { type PhoneHostThread, type PhonePond } from "../fleet/native-phone.js";
import {
  buildFlockThreadDoc,
  flockThreadDoc,
  PHONE_FLOCK_THREAD_CAP,
  reduceFlockEvents,
  type FlockReduction,
} from "./flock-thread.js";
import { flag } from "../squeak/flags.js";
import { buildPondRoom, PHONE_POND_ROOM_CAP, pondRoomDoc } from "./pond-room.js";
import { buildPondThreads, PHONE_POND_THREADS_CAP, pondThreadsDoc } from "./pond-threads.js";
import { type RemoteConfig } from "./remote-types.js";
import type { RemoteBridge } from "./remote-bridge.js";
import type { PublishHost } from "./publish.js";

/** What the moved code reads of the bridge: each member below is the bridge's own (not a copy). */
export type WatchersHost = PublishHost &
  Pick<
    RemoteBridge,
    | "channel"
    | "config"
    | "deps"
    | "flockOut"
    | "hasPairedPhone"
    | "nextSeq"
    | "now"
    | "phoneCaps"
    | "phoneOpen"
    | "pondHostSessions"
    | "pondOf"
    | "pondThreadKeys"
    | "pondThreadsOut"
    | "pondsCache"
    | "presenceFlock"
    | "presencePond"
    | "presenceRoom"
    | "roomOut"
    | "sealForPhone"
    | "stopWatches"
    | "stopped"
    | "wake"
    | "watching"
  >;

/** The Room is read from the host at most this often while a phone has it open. */
const ROOM_READ_MS = 2_000;

/** Events of an open member thread are read at most this often. */
const FLOCK_READ_MS = 2_000;

/** A bare Squeak chat for a host-listed thread the snapshot lacks: enough to open it for history and queue, nothing more. */
function hostThreadSession(thread: PhoneHostThread, pond: PhonePond): FleetSession {
  return {
    key: thread.key,
    source: "squeak-native",
    agent: "claude",
    origin: "squeak",
    sourceId: thread.key.replace(/^squeak-native:/, ""),
    agentSessionId: null,
    hostSessionId: null,
    cwd: thread.cwd,
    repoName: pond.name,
    ...(pond.projectId ? { projectId: pond.projectId } : {}),
    branch: thread.branch ?? null,
    ...(thread.duckId ? { duckId: thread.duckId } : {}),
    title: thread.title || null,
    state: thread.state as FleetSession["state"],
    detail: null,
    lastActivityAt: thread.at,
    transcriptPath: null,
    contextPercent: null,
    retired: false,
    baseRef: null,
    costUsd: null,
    pid: null,
    alive: false,
    git: null,
    stateSource: "squeak",
  } as FleetSession;
}

/**
 * A pond's whole thread list, only while a phone that reads it has that pond open and this Mac knows the pond:
 * written when it changes, deleted the moment the phone leaves, closes, or the Mac stops.
 */
export async function updatePondThreads(this: WatchersHost, config: RemoteConfig): Promise<void> {
  const pondId = this.presencePond;
  const pond = pondId ? this.pondsCache.value?.find((candidate) => candidate.id === pondId) : undefined;
  const allowed =
    Boolean(this.deps.store.watch) &&
    pond !== undefined &&
    this.phoneCaps.includes(PHONE_POND_THREADS_CAP) &&
    this.phoneOpen() &&
    this.hasPairedPhone();
  const out = this.pondThreadsOut;
  if (!allowed || !pond) {
    // The document goes at once; the keys stay while the phone is open, since opening a thread from the page
    // leaves the pond page (an older thread opens through history, which needs its key to be known).
    if (!this.phoneOpen()) {
      this.pondThreadKeys = new Set();
      this.pondHostSessions = new Map();
    }
    if (out) {
      this.pondThreadsOut = null;
      await this.deps.store.delete(this.channel(config, "live", pondThreadsDoc(out.pond)));
    }
    return;
  }
  if (out && out.pond !== pond.id) {
    await this.deps.store.delete(this.channel(config, "live", pondThreadsDoc(out.pond)));
  }
  // The host's own list of the project's chats (bounded like every host read); a down host adds nothing.
  const hostThreads = pond.projectId
    ? ((await Promise.race([
        this.deps.native?.projectThreads?.(pond.projectId).catch(() => null) ?? Promise.resolve(null),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 2_000).unref()),
      ])) ?? [])
    : [];
  const doc = buildPondThreads(
    pond,
    this.deps.snapshot().sessions,
    (session) => this.pondOf(session)?.id === pond.id,
    (session) => chatTitle(session) ?? sessionLabel(session),
    (session) => isUnclaimedHeadless(session),
    hostThreads,
    flag("ducksOwnBranch"),
  );
  const known = new Set(this.deps.snapshot().sessions.map((candidate) => candidate.key));
  this.pondHostSessions = new Map(
    hostThreads
      .filter((thread) => !known.has(thread.key))
      .map((thread) => [thread.key, hostThreadSession(thread, pond)] as const),
  );
  this.pondThreadKeys = new Set(doc.streams.flatMap((stream) => stream.threads.map((thread) => thread.key)));
  // Other members' threads and this person's switches, from the pond itself (Flotilla), bounded like every host read.
  const flock = await Promise.race([
    this.deps.native?.pondFlock?.(pond.pondId ?? pond.id).catch(() => null) ?? Promise.resolve(null),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 2_000).unref()),
  ]);
  if (flock) {
    if (flock.threads.length) doc.flock = flock.threads;
    doc.access = { canMessage: flock.canMessage, ...(flock.reason ? { reason: flock.reason } : {}) };
  }
  const body = JSON.stringify(doc);
  if (out?.pond === pond.id && out.last === body) return;
  this.pondThreadsOut = { pond: pond.id, last: body };
  await this.deps.store.set(this.channel(config, "live", pondThreadsDoc(pond.id)), {
    box: this.sealForPhone(config, { ...doc, seq: this.nextSeq() }),
    at: this.now(),
  });
}

/**
 * The Room of the pond a phone has open (`pond-room.ts`): read from the host (an Owner's own) or from what the
 * Owner's Mac published (a Member's), reduced to the rows the phone draws, written sealed into `live` when it
 * changes and deleted the moment the phone leaves. Posting and Tasks are signed `pond` commands; nothing here writes.
 */
export async function updatePondRoom(this: WatchersHost, config: RemoteConfig): Promise<void> {
  const pond = this.presenceRoom
    ? this.pondsCache.value?.find((candidate) => candidate.id === this.presenceRoom)
    : undefined;
  const native = this.deps.native;
  const allowed =
    Boolean(this.deps.store.watch) &&
    pond !== undefined &&
    Boolean(native?.roomPage) &&
    this.phoneCaps.includes(PHONE_POND_ROOM_CAP) &&
    this.phoneOpen() &&
    this.hasPairedPhone();
  const out = this.roomOut;
  if (!allowed || !pond || !native?.roomPage) {
    if (out) {
      this.roomOut = null;
      await this.deps.store.delete(this.channel(config, "live", pondRoomDoc(out.pond)));
    }
    return;
  }
  if (out && out.pond !== pond.id) {
    await this.deps.store.delete(this.channel(config, "live", pondRoomDoc(out.pond)));
  }
  const current = out && out.pond === pond.id ? out : null;
  if (current && this.now() - current.readAt < ROOM_READ_MS) return;
  const read = await Promise.race([
    native.roomPage(pond).catch(() => null),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 3_000).unref()),
  ]);
  if (!read) {
    // The host cannot say: keep what the phone has, and look again later.
    if (current) this.roomOut = { ...current, readAt: this.now() };
    return;
  }
  const doc = buildPondRoom(pond.id, read);
  const body = JSON.stringify(doc);
  this.roomOut = { pond: pond.id, readAt: this.now(), last: body };
  if (current && current.last === body) return;
  await this.deps.store.set(this.channel(config, "live", pondRoomDoc(pond.id)), {
    box: this.sealForPhone(config, { ...doc, seq: this.nextSeq() }),
    at: this.now(),
  });
}

/** Delete a published Room (stop, reset); best effort. */
export function dropPondRoom(this: WatchersHost, config: RemoteConfig | null): void {
  const out = this.roomOut;
  this.roomOut = null;
  if (out && config)
    void this.deps.store.delete(this.channel(config, "live", pondRoomDoc(out.pond))).catch(() => undefined);
}

/**
 * A pond member's thread the phone has open: its events read through the pond (never from the starter's files),
 * reduced to rows and written sealed into `live` when they change, deleted the moment the phone leaves, closes or
 * loses `see`. Messaging is a separate signed `pond` command; nothing here can write to the thread.
 */
export async function updateFlockThread(this: WatchersHost, config: RemoteConfig): Promise<void> {
  const pondId = this.presencePond;
  const pond = pondId ? this.pondsCache.value?.find((candidate) => candidate.id === pondId) : undefined;
  const thread = this.presenceFlock;
  const native = this.deps.native;
  const allowed =
    Boolean(this.deps.store.watch) &&
    pond !== undefined &&
    thread !== null &&
    Boolean(native?.flockThread && native.flockEvents) &&
    this.phoneCaps.includes(PHONE_FLOCK_THREAD_CAP) &&
    this.phoneOpen() &&
    this.hasPairedPhone();
  const out = this.flockOut;
  if (!allowed || !pond || !thread || !native?.flockThread || !native.flockEvents) {
    if (out) {
      this.flockOut = null;
      await this.deps.store.delete(this.channel(config, "live", flockThreadDoc(out.thread)));
    }
    return;
  }
  const hostId = pond.pondId ?? pond.id;
  if (out && out.thread !== thread) {
    await this.deps.store.delete(this.channel(config, "live", flockThreadDoc(out.thread)));
  }
  const current = out && out.thread === thread && out.pond === pond.id ? out : null;
  if (current && this.now() - current.readAt < FLOCK_READ_MS) return;
  const bounded = <T>(promise: Promise<T | null>): Promise<T | null> =>
    Promise.race([
      promise.catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 3_000).unref()),
    ]);
  const found = await bounded(native.flockThread(hostId, thread));
  if (!found) {
    // Not theirs to see (any more): nothing is published, and what was is taken back.
    if (out) {
      this.flockOut = null;
      await this.deps.store.delete(this.channel(config, "live", flockThreadDoc(out.thread)));
    }
    return;
  }
  const before: FlockReduction = current?.reduced ?? { entries: [], state: null, lastSeq: 0 };
  const read = await bounded(native.flockEvents(hostId, thread, before.lastSeq));
  const reduced = read ? reduceFlockEvents(before, read.events) : before;
  const doc = buildFlockThreadDoc(pond.id, found.thread, found.access, reduced);
  const body = JSON.stringify(doc);
  const unchanged = current !== null && current.last === body;
  this.flockOut = { pond: pond.id, thread, reduced, readAt: this.now(), last: body };
  if (unchanged) return;
  await this.deps.store.set(this.channel(config, "live", flockThreadDoc(thread)), {
    box: this.sealForPhone(config, { ...doc, seq: this.nextSeq() }),
    at: this.now(),
  });
}

export function dropFlockThread(this: WatchersHost, config: RemoteConfig | null): void {
  const out = this.flockOut;
  this.flockOut = null;
  if (out && config)
    void this.deps.store.delete(this.channel(config, "live", flockThreadDoc(out.thread))).catch(() => undefined);
}

/** Delete a published pond thread list (stop, reset); best effort. */
export function dropPondThreads(this: WatchersHost, config: RemoteConfig | null): void {
  const out = this.pondThreadsOut;
  this.pondThreadsOut = null;
  this.pondThreadKeys = new Set();
  this.pondHostSessions = new Map();
  if (out && config)
    void this.deps.store.delete(this.channel(config, "live", pondThreadsDoc(out.pond))).catch(() => undefined);
}

/** Watch what phones write: presence and commands (and device requests on Catalyst). One stream each. */
export function ensureWatches(this: WatchersHost): void {
  const watch = this.deps.store.watch?.bind(this.deps.store);
  const config = this.config;
  if (!watch || this.stopped || !config) {
    if (!config) this.stopWatches();
    return;
  }
  if (this.watching?.channelId === config.channelId) {
    return;
  }
  this.stopWatches();
  const onError = (error: Error) => {
    logger.debug("remote watch dropped; reconnecting", { error: error.message });
    // The safety pass may be minutes away while the stream was healthy: run one now, and it re-arms the 60 s net.
    this.wake();
  };
  this.watching = {
    channelId: config.channelId,
    stops: [
      this.channel(config, "state", "presence"),
      this.channel(config, "commands"),
      ...(this.deps.location?.()?.provider === "catalyst" ? [this.channel(config, "devreqs")] : []),
    ].map((path) => watch(path, () => this.wake(), { onError })),
  };
}

export function stopWatches(this: WatchersHost): void {
  for (const stop of this.watching?.stops ?? []) {
    stop();
  }
  this.watching = null;
}
