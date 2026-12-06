import { type CloudStore, type WatchSource } from "../cloud/store.js";

import { logger } from "../utils/logger.js";

import { type PondStanding } from "./pond-standing.js";
import type { ChannelDoc } from "../cloud/store.js";

import { memberIdOf, openFromMember, signedText, verifyText } from "./crypto.js";

import { PondRegistry } from "./pond-registry.js";

export { CLOUD_DOWN, OFFLINE_WRITE, OWN_THREADS_OFF } from "./sentences.js";

export { REMOTE_NO_CODE, VIEWERS_READ, noMessageWithoutAsking } from "./thread-hub.js";

import { personName } from "../native/room-voice.js";

import { FlotillaError, POND_ID, readMeta, memberOfDevice, type MemberDoc, type PondMeta } from "./types.js";

import type { FlotillaOptions, Identity, LocalPond, StoredStatus, SyncStats } from "./service.js";

// Sync: how this Mac keeps its Ponds in step with the relay: the account's Ponds (a device joined in a browser first), the
// refresh pass over one Pond (members, meta, keys, invites, device requests, queued acts), the watch on each Pond, the wake
// and back-off timers, and the five-minute counters. Split out of FlotillaService (05.11): the bodies are the ones that
// lived there; what they reached into `this` for is the `SyncHost` below. FlotillaService keeps every public name and delegates.

/** A Mac asks the relay for its account's ponds at most this often (and at sign-in). */
export const ACCOUNT_SYNC_MS = 5 * 60_000;
export const TERMINAL: readonly StoredStatus[] = ["removed", "denied", "revoked", "expired"];
/** An owner's Mac re-reads its members' account names at most this often per pond (one relay call per 50 members). */
export const NAME_REFRESH_MS = 30 * 60_000;
const BACKOFF_FIRST_MS = 30_000;
const BACKOFF_MAX_MS = 10 * 60_000;
/** The safety poll: only a net under the stream. */
const POLL_ALONE_MS = 5 * 60_000;
const POLL_SHARED_MS = 2 * 60_000;
const STATS_MS = 5 * 60_000;

export interface SyncHost {
  accountEmail(): string | null;
  accountLabel(): string;
  adoptDeviceRequests(pond: LocalPond): Promise<void>;
  adoptPolicy(pond: LocalPond, meta: PondMeta): boolean;
  applyQueuedActs(pond: LocalPond): Promise<void>;
  docPath(pondId: string, kind: string, doc: string): string;
  emailField(): { email?: string };
  emit(event: string, ...args: unknown[]): boolean;
  forgetPond(pondId: string): void;
  listeners(event: string): Array<(...args: never[]) => unknown>;
  markEnded(pond: LocalPond, status: "removed" | "denied" | "revoked" | "expired", deleted?: boolean): "removed";
  meIn(pond: LocalPond): Identity & { id: string };
  members(pond: LocalPond): Promise<Map<string, MemberDoc>>;
  membersRead(pond: LocalPond): Promise<{ members: Map<string, MemberDoc>; raw: number }>;
  now(): number;
  onAccessEnded(pond: LocalPond): Promise<"ok" | "removed" | "waiting" | "offline">;
  pondIds(): string[];
  readSigned(
    pond: LocalPond,
    kind: string,
    docId: string,
    doc: ChannelDoc,
    keyOf: (device: string) => string | string[] | null,
  ): { value: unknown; device: string } | null;
  reconcileAccountIndex(pond: LocalPond): Promise<void>;
  registerSelf(): Promise<void>;
  rememberOwnerName(pond: LocalPond, members: Map<string, MemberDoc>): void;
  resumeEndings(): Promise<void>;
  save(): void;
  standing(pond: LocalPond, live?: Map<string, MemberDoc>): PondStanding;
  storeOf(pond: LocalPond): CloudStore;
  takeEcho(pondId: string): boolean;
  writeMember(pond: LocalPond, member: MemberDoc): Promise<void>;
  identity(): Identity & { id: string };
  isAccessEnded(error: unknown): boolean;
  syncInvites(pond: LocalPond): Promise<unknown>;
  renewTokens(pond: LocalPond): Promise<void>;
  registry: PondRegistry;
  options: FlotillaOptions;
}

export class Sync {
  constructor(private readonly host: SyncHost) {}

  private readonly watches = new Map<string, () => void>();
  private readonly running = new Set<string>();
  private readonly dirty = new Set<string>();
  private readonly nameChecks = new Map<string, number>();
  accountSyncAt = 0;
  private accountSyncing = false;
  private statsTimer: NodeJS.Timeout | null = null;
  private stats: SyncStats = Sync.emptyStats();
  private readonly wakeTimers = new Map<string, { timer: NodeJS.Timeout; quiet: boolean }>();
  private readonly lastRunAt = new Map<string, number>();
  private readonly backoffs = new Map<string, { ms: number; until: number }>();
  /** Ponds whose device request the relay refused or could not take: not asked again until then. */
  private readonly deviceSkips = new Map<string, number>();

  private static emptyStats(): SyncStats {
    return {
      refreshes: 0,
      relayCalls: 0,
      streamEvents: 0,
      skippedOwnEcho: 0,
      coalesced: 0,
      polls: 0,
      backoffs: 0,
      presenceWrites: 0,
      presenceSkipped: 0,
    };
  }

  /** The counters since the last call (and resets them): what the five-minute log line prints. */
  takeStats(): SyncStats {
    const out = this.stats;
    this.stats = Sync.emptyStats();
    return out;
  }

  /** Back-off for a pond the relay rate-limited, if any (ms left). */
  backoffLeft(pondId: string): number {
    const b = this.backoffs.get(pondId);
    return b ? Math.max(0, b.until - this.host.now()) : 0;
  }

  /** The account on this Mac changed (signed in): the next sync is not held back by the last one. */
  accountChanged(): void {
    this.accountSyncAt = 0;
    this.deviceSkips.clear();
    this.host.registry.clearLeft();
  }

  /** Runs `syncAccountPonds` in the background at most every few minutes; never throws. */
  syncAccountPondsSoon(): void {
    if (this.host.now() - this.accountSyncAt < ACCOUNT_SYNC_MS) return;
    void this.syncAccountPonds().catch(() => undefined);
  }

  /**
   * A Mac signed in to an account that is a member of ponds it has not opened (it joined in a browser first) asks to be
   * added to each: the relay lists them for this account only, and the owner's Mac adds this device. No invite, code or
   * approval. A pond already here, in any state, is left alone, and a removed device is refused by the relay.
   */
  async syncAccountPonds(): Promise<number> {
    const relay = this.host.options.relay;
    if (!relay?.accountPonds || !relay.requestDevice || this.accountSyncing) return 0;
    this.accountSyncing = true;
    this.accountSyncAt = this.host.now();
    let asked = 0;
    try {
      await this.host.registerSelf();
      let list;
      try {
        list = await relay.accountPonds();
      } catch {
        return 0;
      }
      const me = this.host.identity();
      this.host.registry.pruneLeft(new Set(list.filter((e) => !e.left && !e.deleted).map((e) => e.pondId)));
      for (const entry of list) {
        if (entry.deleted) {
          // The Owner deleted the pond and this device missed the Owner's note: it still reads "<Pond> was deleted".
          const mine = this.host.registry.get(entry.pondId);
          if (mine && !this.host.standing(mine).owner && !TERMINAL.includes(mine.status))
            this.host.markEnded(mine, "removed", true);
          continue;
        }
        if (entry.left) {
          // This account left the pond on another device: drop it here and never ask for it again.
          const mine = this.host.registry.get(entry.pondId);
          if (mine && !this.host.standing(mine).owner) {
            this.host.forgetPond(entry.pondId);
            this.host.emit("changed", entry.pondId);
          }
          continue;
        }
        const existing = this.host.registry.get(entry.pondId);
        const lapsed =
          existing?.deviceJoin && existing.status === "pending" && (existing.inviteExpiresAt ?? 0) <= this.host.now();
        if (existing && !TERMINAL.includes(existing.status) && !lapsed) continue;
        if ((this.deviceSkips.get(entry.pondId) ?? 0) > this.host.now()) continue;
        if ((this.host.registry.leftUntil(entry.pondId) ?? 0) > this.host.now()) continue;
        if (!POND_ID.test(entry.pondId)) continue;
        let issued;
        try {
          issued = await relay.requestDevice({
            pondId: entry.pondId,
            publicKey: me.publicKey,
            boxKey: me.publicKey,
            client: me.nest === null ? "web" : "mac",
            nest: me.nest,
          });
        } catch {
          // Refused (removed, rate limit) or unreachable: not again for a while.
          this.deviceSkips.set(entry.pondId, this.host.now() + ACCOUNT_SYNC_MS * 3);
          continue;
        }
        const at = this.host.now();
        this.host.registry.set({
          id: entry.pondId,
          name: (entry.name ?? "A pond").slice(0, 200),
          ...(entry.ownerName ? { ownerName: entry.ownerName.slice(0, 100) } : {}),
          status: "pending",
          role: "viewer",
          ownerKey: entry.ownerKey,
          location: { provider: "catalyst", relayUrl: relay.url },
          joinToken: issued.token,
          deviceJoin: true,
          keys: {},
          current: 0,
          requestId: issued.reqId,
          inviteExpiresAt: issued.expiresAt,
          requestedAt: at,
          threads: {},
          nonces: {},
        });
        this.host.save();
        asked += 1;
        this.watch(entry.pondId);
        this.wake(entry.pondId);
        this.host.emit("changed", entry.pondId);
      }
    } finally {
      this.accountSyncing = false;
    }
    return asked;
  }

  /** Reads what changed that this Mac must act on: an approval, a rotated key, a removal. Then tells listeners. */
  async refresh(pondId: string, options: { quiet?: boolean } = {}): Promise<void> {
    const pond = this.host.registry.get(pondId);
    if (!pond || TERMINAL.includes(pond.status)) return;
    if (pond.local) return;
    const before = options.quiet ? JSON.stringify(pond) : "";
    if (pond.status === "pending") {
      await this.refreshPending(pond);
    } else {
      await this.refreshActive(pond);
    }
    // A safety poll that found this Mac's own record unchanged says nothing: the app need not read the pond again.
    if (options.quiet && JSON.stringify(this.host.registry.get(pondId)) === before) return;
    this.host.emit("changed", pondId);
  }

  /**
   * A later device of an account already in the Pond, waiting for the Owner's Mac to seal the key (docs/ponds.md, "Members
   * are accounts"): in once its key is a member's, gone when the relay refuses its read token or the token runs out.
   */
  private async refreshPending(pond: LocalPond): Promise<void> {
    // A pending record that is no device's (an old join request) has nothing to wait on.
    if (!pond.deviceJoin) return this.host.forgetPond(pond.id);
    const me = this.host.identity();
    const lapsed = (): boolean => pond.inviteExpiresAt !== undefined && this.host.now() >= pond.inviteExpiresAt;
    let read: { members: Map<string, MemberDoc>; raw: number };
    try {
      read = await this.host.membersRead(pond);
      if (read.members.size === 0 && read.raw > 0) {
        // Let in with a newer key than the first: the key arrives in this member's own keys document.
        await this.syncKeys(pond, false);
        read = await this.host.membersRead(pond);
      }
    } catch (error) {
      if (!this.host.isAccessEnded(error)) throw error;
      // A device's own token refused (it ran out, or the owner ended it): nothing to show, the account's ponds ask again.
      return this.dropDeviceJoin(pond);
    }
    const mine = memberOfDevice(read.members, me.id);
    if (mine) {
      pond.status = "active";
      pond.role = mine.role;
      // A later device of someone acts as that member from here on (the id the owner's documents name).
      if (mine.id !== me.id) pond.memberId = mine.id;
      delete pond.deviceJoin;
      delete pond.requestedAt;
      this.host.rememberOwnerName(pond, read.members);
      this.host.save();
      await this.syncKeys(pond, false);
      const meta = await this.meta(pond);
      if (meta) {
        pond.name = meta.name;
        if (meta.gitRemote) pond.gitRemote = meta.gitRemote;
        this.host.adoptPolicy(pond, meta);
        this.host.save();
      }
      this.host.emit("joined", pond.id);
      return;
    }
    this.host.rememberOwnerName(pond, read.members);
    // No join request document: the device's read token runs out, and the next sync asks again.
    if (lapsed()) this.dropDeviceJoin(pond);
  }

  /** A device's request that nobody answered (or whose token the relay refused) leaves nothing behind. */
  private dropDeviceJoin(pond: LocalPond): void {
    this.deviceSkips.set(pond.id, this.host.now() + ACCOUNT_SYNC_MS);
    this.host.forgetPond(pond.id);
  }

  private async refreshActive(pond: LocalPond): Promise<void> {
    const me = this.host.meIn(pond);
    try {
      await this.syncKeys(pond);
    } catch (error) {
      if (!this.host.isAccessEnded(error)) throw error;
      if ((await this.host.onAccessEnded(pond)) === "removed") return;
    }
    if (!this.host.standing(pond).owner) {
      const read = await this.host.membersRead(pond).catch((error: unknown) => {
        if (this.host.isAccessEnded(error)) return "ended" as const;
        throw error;
      });
      if (read === "ended") {
        await this.host.onAccessEnded(pond);
        return;
      }
      const mine = memberOfDevice(read.members, this.host.identity().id);
      void me;
      if (mine) {
        pond.role = mine.role;
        this.host.rememberOwnerName(pond, read.members);
        this.host.save();
      } else if (read.members.size > 0 || read.raw === 0) {
        this.host.markEnded(pond, "removed");
        return;
      }
      // The owner may have renamed the pond.
      const meta = await this.meta(pond).catch(() => null);
      if (meta && meta.name !== pond.name) {
        pond.name = meta.name;
        this.host.save();
      }
      // ...or changed what Members may do: this Mac's own checks and `me.can` follow at once.
      if (meta && this.host.adoptPolicy(pond, meta)) {
        this.host.save();
        this.host.emit("changed", pond.id);
      }
    }
    // This Mac's account may be a member of ponds it has not opened yet (it joined in a browser first).
    this.syncAccountPondsSoon();
    if (this.host.standing(pond).owner) {
      await this.host.applyQueuedActs(pond).catch(() => undefined);
      // The relay's invite record first: a person who joined is listed so their devices can ask, and is made a Member when one does.
      await this.host.syncInvites(pond).catch(() => undefined);
      await this.host.adoptDeviceRequests(pond).catch(() => undefined);
      await this.host.reconcileAccountIndex(pond).catch(() => undefined);
      await this.host.renewTokens(pond).catch(() => undefined);
      await this.refreshMemberNames(pond).catch(() => undefined);
    }
  }

  /**
   * An owner's Mac keeps member names equal to their accounts' (a person may change their name at Zoho or Google): at most
   * every 30 minutes per pond, one relay call for up to 50 members, a member document rewritten only when a name differs.
   * The owner's own document follows this Mac's account the same way.
   */
  private async refreshMemberNames(pond: LocalPond): Promise<void> {
    const account = this.host.options.account;
    if (!account || pond.local || pond.status !== "active") return;
    const at = this.host.now();
    if (at - (this.nameChecks.get(pond.id) ?? 0) < NAME_REFRESH_MS) return;
    this.nameChecks.set(pond.id, at);
    const me = this.host.identity();
    const members = await this.host.members(pond);
    const mine = members.get(me.id);
    const own = this.host.accountLabel();
    const ownEmail = this.host.accountEmail();
    if (mine && (mine.name !== own || (ownEmail && mine.email !== ownEmail))) {
      await this.host.writeMember(pond, { ...mine, name: own, ...this.host.emailField() });
    }
    const withAccount = [...members.values()].filter((m) => m.accountId && m.id !== me.id);
    for (let i = 0; i < withAccount.length; i += 50) {
      const chunk = withAccount.slice(i, i + 50);
      const found = await account.names(chunk.map((m) => m.accountId!));
      for (const m of chunk) {
        const row = found.names[m.accountId!];
        const name = row ? personName(row.name, row.email) : undefined;
        if (row && name && (name !== m.name || (row.email && row.email !== m.email))) {
          await this.host.writeMember(pond, { ...m, name, ...(row.email ? { email: row.email.slice(0, 200) } : {}) });
        }
      }
    }
  }

  private async meta(pond: LocalPond): Promise<PondMeta | null> {
    const doc = await this.host.storeOf(pond).get(this.host.docPath(pond.id, "pond", "meta"));
    if (!doc) return null;
    const read = this.host.readSigned(pond, "pond", "meta", doc, (d) =>
      d === memberIdOf(pond.ownerKey) ? pond.ownerKey : null,
    );
    const meta = read ? readMeta(read.value) : null;
    return meta && meta.ownerKey === pond.ownerKey ? meta : null;
  }

  /** Picks up a rotated pond key: sealed to this member's public key, signed by the owner. */
  async syncKeys(pond: LocalPond, allowRemoval = true): Promise<void> {
    const me = this.host.identity();
    const docPath = this.host.docPath(pond.id, "keys", me.id);
    const doc = await this.host.storeOf(pond).get(docPath);
    if (!doc?.sig || doc.device !== memberIdOf(pond.ownerKey)) return;
    if (!verifyText(pond.ownerKey, signedText(docPath, doc.box), doc.sig)) return;
    try {
      const grant = openFromMember<{
        version: number;
        key: string;
        versions?: unknown;
        removed?: unknown;
        deleted?: unknown;
        token?: { value?: unknown; expiresAt?: unknown };
      }>(me.privateKey, doc.box);
      if (grant.removed === true) {
        // A person asking to join again still has the old note: it ends nothing until the owner approves.
        if (allowRemoval) this.host.markEnded(pond, "removed", grant.deleted === true);
        return;
      }
      const held: Array<[string, string]> = [];
      if (typeof grant.version === "number" && typeof grant.key === "string")
        held.push([String(grant.version), grant.key]);
      if (grant.versions && typeof grant.versions === "object" && !Array.isArray(grant.versions)) {
        for (const [v, k] of Object.entries(grant.versions as Record<string, unknown>))
          if (/^\d{1,6}$/.test(v) && typeof k === "string" && k) held.push([v, k]);
      }
      let learned = false;
      for (const [v, k] of held) {
        if (pond.keys[v]) continue;
        pond.keys[v] = k;
        pond.current = Math.max(pond.current, Number(v));
        learned = true;
      }
      if (learned) this.host.save();
      const t = grant.token;
      if (t && typeof t.value === "string" && typeof t.expiresAt === "number" && pond.token?.value !== t.value) {
        pond.token = { value: t.value, expiresAt: t.expiresAt };
        this.host.save();
        this.rebind(pond);
      }
    } catch {
      // Not sealed to this key: ignore.
    }
  }

  /** The credential changed (the join token gave way to the pond token): watch through the store it now opens. */
  private rebind(pond: LocalPond): void {
    const stop = this.watches.get(pond.id);
    if (!stop) return;
    stop();
    this.watches.delete(pond.id);
    this.watch(pond.id);
  }

  // watching: a wake-up only, never data

  watch(pondId: string): void {
    const pond = this.host.registry.get(pondId);
    if (!pond || pond.local || this.watches.has(pondId)) return;
    let stop: () => void;
    try {
      const alone = (this.host.registry.snapshot(pondId)?.counts.members ?? 0) <= 1;
      stop = this.host.storeOf(pond).watch(`channels/${pondId}`, (source) => this.onNotice(pondId, source), {
        pollMs: alone ? POLL_ALONE_MS : POLL_SHARED_MS,
      });
    } catch {
      return; // no cloud on this Mac: nothing to watch
    }
    this.watches.set(pondId, stop);
  }

  /** Starts watching every pond this Mac is in and runs one pass for each. */
  /** The old invite records (a code carried the pond key) and join words are gone: they leave `ponds.json` too. */
  private dropOldInvites(): void {
    let changed = false;
    for (const pond of this.host.registry.all()) {
      const old = pond as unknown as Record<string, unknown>;
      for (const key of ["invites", "words", "requestedRole"]) {
        if (key in old) {
          delete old[key];
          changed = true;
        }
      }
    }
    if (changed) this.host.save();
  }

  start(): void {
    this.dropOldInvites();
    // An end that was half done (a delete the cloud refused, a removal whose index call failed) carries on now.
    void this.host.resumeEndings();
    for (const id of this.host.pondIds()) {
      this.watch(id);
      this.wake(id);
    }
    // Ponds this Mac's account is a member of, joined elsewhere first (a browser), arrive here without an invite.
    this.syncAccountPondsSoon();
    if (!this.statsTimer) {
      this.statsTimer = setInterval(() => this.logStats(), STATS_MS);
      this.statsTimer.unref?.();
    }
  }

  /** One line per 5 minutes, only when something happened: how busy the pond sync was. */
  private logStats(): void {
    const stats = this.takeStats();
    if (Object.values(stats).every((n) => n === 0)) return;
    logger.info("ponds sync (5 min)", { ...stats });
  }

  stop(): void {
    if (this.statsTimer) clearInterval(this.statsTimer);
    this.statsTimer = null;
    for (const { timer } of this.wakeTimers.values()) clearTimeout(timer);
    this.wakeTimers.clear();
    for (const stop of this.watches.values()) stop();
    this.watches.clear();
  }

  /**
   * What the watch's callback does. A notice from the stream is only "something in this pond may have changed": the
   * echo of this Mac's own write is dropped, a burst becomes one read a second later, and a pond the relay rate-limited
   * waits out its back-off. A safety poll reads quietly (it tells the app only if this Mac's own record changed).
   */
  onNotice(pondId: string, source: WatchSource = "stream"): void {
    if (source === "poll") this.stats.polls += 1;
    if (source === "stream") {
      this.stats.streamEvents += 1;
      if (this.host.takeEcho(pondId)) {
        this.stats.skippedOwnEcho += 1;
        return;
      }
      // Anyone reading this pond live (a Member's open Room) hears at once; the read below still waits out its debounce.
      this.host.emit("notice", pondId);
    }
    // The start already read it (or is about to): the watch's own first call adds nothing.
    if (source === "first" && this.host.now() - (this.lastRunAt.get(pondId) ?? -Infinity) < 10_000) return;
    this.schedule(pondId, source === "poll");
  }

  private schedule(pondId: string, quiet: boolean): void {
    const waiting = this.wakeTimers.get(pondId);
    if (waiting) {
      if (!quiet) waiting.quiet = false;
      this.stats.coalesced += 1;
      return;
    }
    const now = this.host.now();
    const last = this.lastRunAt.get(pondId);
    const debounce = this.host.options.wakeDebounceMs ?? 1_000;
    const gap = Math.max(
      debounce,
      last === undefined ? 0 : last + (this.host.options.wakeMinIntervalMs ?? 3_000) - now,
      this.backoffLeft(pondId),
    );
    const entry = {
      quiet,
      timer: setTimeout(() => {
        this.wakeTimers.delete(pondId);
        this.wake(pondId, { quiet: entry.quiet });
      }, gap),
    };
    entry.timer.unref?.();
    this.wakeTimers.set(pondId, entry);
  }

  /** The relay said 429: this pond is left alone for a while, longer each time, with jitter. */
  private backOff(pondId: string): void {
    const prev = this.backoffs.get(pondId);
    const ms = Math.min(prev ? prev.ms * 2 : BACKOFF_FIRST_MS, BACKOFF_MAX_MS);
    const jitter = 0.8 + 0.4 * (this.host.options.random ?? Math.random)();
    this.backoffs.set(pondId, { ms, until: this.host.now() + Math.round(ms * jitter) });
    this.stats.backoffs += 1;
  }

  /** A change during a pass schedules another, so nothing is dropped until a safety poll. */
  wake(pondId: string, options: { quiet?: boolean } = {}): void {
    if (this.running.has(pondId)) {
      this.dirty.add(pondId);
      return;
    }
    let quiet = options.quiet === true;
    this.running.add(pondId);
    void (async () => {
      try {
        do {
          this.dirty.delete(pondId);
          this.lastRunAt.set(pondId, this.host.now());
          this.stats.refreshes += 1;
          try {
            await this.refresh(pondId, { quiet });
            await this.pass(pondId);
            this.backoffs.delete(pondId);
          } catch (error) {
            if (error instanceof FlotillaError && error.extra.rateLimited === true) this.backOff(pondId);
            this.host.emit("error-pass", error);
          }
          quiet = false;
          // A pond in back-off is not read again straight away, whatever changed meanwhile.
          if (this.backoffLeft(pondId) > 0) {
            this.dirty.delete(pondId);
            this.schedule(pondId, false);
          }
        } while (this.dirty.has(pondId));
      } finally {
        this.running.delete(pondId);
      }
    })();
  }

  /** The bridge's work after a refresh (commands for this Mac's threads). Subscribers may be async. */
  async pass(pondId: string): Promise<void> {
    const listeners = this.host.listeners("pass") as Array<(id: string) => unknown>;
    for (const listener of listeners) await listener(pondId);
  }

  /** One more relay call, for the five-minute counters. */
  countRelayCall(): void {
    this.stats.relayCalls += 1;
  }

  /** Stops watching a Pond's channel (a Pond that ended or was forgotten). */
  unwatch(pondId: string): void {
    this.watches.get(pondId)?.();
    this.watches.delete(pondId);
  }

  /** Forgets a Pond's rate-limit back-off. */
  forgetBackoff(pondId: string): void {
    this.backoffs.delete(pondId);
  }
}
