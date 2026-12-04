/**
 * The channel's documents in Zoho Catalyst, through the `squeak_relay` function (docs/cloud-layer.md,
 * cloud/catalyst-relay): the same five operations as `RtdbRest`.
 *
 * `watch` calls back once now, on each live notice (`squeak-live`, `LiveClient`) when this store has one, and on a safety poll. It
 * opens no Data Streams socket (ADR 0012). A notice says only that a feed changed; the reader re-reads through the store.
 */

import type { ChannelDoc } from "./store.js";
import { FeedMirror, type FeedPage } from "./change-feed.js";
import { LiveClient, type LiveState } from "./live-notices.js";
import { macClientHeaders, updateGate } from "./client-version.js";
import { BlobRefused, type CloudStore, type CloudWatchOptions, type WatchSource } from "./store.js";

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface CatalystStoreOptions {
  /** The relay's base URL, already checked (`relayBaseUrl`). */
  baseUrl: string;
  /** The store-wide key: an owner's. Exactly one of `relayKey` and `pondToken`. */
  relayKey?: string;
  /** Squeak's hosted relay: this Mac's own key (provisioned after sign-in), sent as `x-squeak-mac-key`. */
  macKey?: string;
  /** Called when the relay answers 401 to a request (a revoked Mac key). Never receives the response. */
  onUnauthorized?: () => void;
  /**
   * A pond-scoped token (docs/ponds.md, "Scoped tokens"): good for one pond's channel, sent as `x-squeak-pond-token`.
   * A member holds this and never the relay key; its notices come from `squeak-live` with the hosted Mac's key
   * (`live.macKey`), else from the safety poll alone.
   */
  pondToken?: string;
  /**
   * `squeak-live` (docs/cloud-layer.md, "Live notices"): one stream per Mac, a hosted Mac's own key only. Set, its notices
   * drive the feed reads; unset, the store only polls (the daemon opens no Data Streams socket). `onState` hears "live" / "reconnecting" (the Mac's one connection state, issue #130).
   */
  live?: {
    url: string;
    deviceId: string;
    /** A pond-scoped member store: the hosted Mac's key, which `squeak-live` takes (it does not take a pond token). */
    macKey?: string;
    fetch?: FetchLike;
    onState?: (state: LiveState) => void;
    pollMs?: number;
    handoverMs?: number;
    retryMinMs?: number;
    retryMaxMs?: number;
  };
  fetch?: FetchLike;
  /** The safety poll, 60 s as with the Realtime Database's callers. */
  pollMs?: number;
  /** The safety poll while the stream is healthy (default 5 min). */
  healthyPollMs?: number;
}

const POLL_MS = 60_000;
/** While the stream is up and has said hello, a watcher's safety poll stretches to this: a notice carries the news. */
const HEALTHY_POLL_MS = 5 * 60_000;
export class CatalystStore implements CloudStore {
  private readonly base: string;
  private readonly header: { name: "x-squeak-relay" | "x-squeak-mac-key" | "x-squeak-pond-token"; value: string };
  private readonly onUnauthorized: (() => void) | undefined;
  private readonly scoped: boolean;
  private readonly fetchImpl: FetchLike;
  private readonly hub: WatcherSet;
  private readonly feed: FeedMirror;
  private liveClient: LiveClient | null = null;
  private readonly liveOptions: CatalystStoreOptions["live"] | undefined;
  /** The credential `squeak-live` is given. */
  private readonly liveHeader: { name: string; value: string };

  constructor(options: CatalystStoreOptions) {
    this.base = options.baseUrl.replace(/\/+$/, "");
    if ([options.relayKey, options.macKey, options.pondToken].filter(Boolean).length !== 1) {
      throw new Error("A Catalyst store takes a relay key, a Mac key or a pond token, one of them.");
    }
    this.onUnauthorized = options.onUnauthorized;
    this.scoped = Boolean(options.pondToken);
    this.header = options.pondToken
      ? { name: "x-squeak-pond-token", value: options.pondToken }
      : options.macKey
        ? { name: "x-squeak-mac-key", value: options.macKey }
        : { name: "x-squeak-relay", value: options.relayKey! };
    this.fetchImpl = options.fetch ?? fetch;
    this.feed = new FeedMirror({
      changes: (pondId, since) => this.changes(pondId, since),
      listPlain: (collection) => this.listPlain(collection),
      getRaw: (path) => this.getRaw(path),
    });
    // Live notices are for a hosted Mac: its own key, or (a pond-scoped member store) the Mac's key named in `live.macKey`.
    // Any other store (a relay key, SQUEAK_LIVE_URL=off) is woken by the safety poll alone.
    this.liveOptions = options.macKey || (options.pondToken && options.live?.macKey) ? options.live : undefined;
    this.liveHeader =
      options.pondToken && options.live?.macKey
        ? { name: "x-squeak-mac-key", value: options.live.macKey }
        : this.header;
    this.hub = new WatcherSet(() => this.liveClient?.state === "live");
    this.pollMs = options.pollMs ?? POLL_MS;
    this.healthyPollMs = options.healthyPollMs ?? HEALTHY_POLL_MS;
  }

  private readonly pollMs: number;
  private readonly healthyPollMs: number;

  async get(path: string): Promise<ChannelDoc | null> {
    const response = await this.call(`/doc?path=${encodeURIComponent(path)}`, { method: "GET" }, 10_000);
    if (response.status === 404) return null;
    await ensureOk(response, "get");
    const body = (await response.json()) as { doc?: unknown };
    return toDoc(body.doc);
  }

  /**
   * A document as the relay stores it, unparsed: for the relay's own plain-JSON documents, which have no
   * `box`. Null when absent or on any failure. Not part of `CloudStore`: a Firebase store has none of them.
   */
  async getRaw(path: string): Promise<unknown | null> {
    try {
      const response = await this.call(`/doc?path=${encodeURIComponent(path)}`, { method: "GET" }, 10_000);
      if (!response.ok) return null;
      return ((await response.json()) as { doc?: unknown }).doc ?? null;
    } catch {
      return null;
    }
  }

  /** A collection's documents as the relay stores them, unparsed: the relay-owned plain-JSON kinds (`devreqs`). Empty on any failure. */
  async listRaw(collection: string): Promise<Array<{ id: string; doc: unknown }>> {
    try {
      const response = await this.call(`/list?prefix=${encodeURIComponent(collection)}`, { method: "GET" }, 10_000);
      if (!response.ok) return [];
      const body = (await response.json()) as { items?: unknown };
      if (!Array.isArray(body.items)) return [];
      return body.items.flatMap((item: unknown) => {
        const { id, doc } = (item ?? {}) as { id?: unknown; doc?: unknown };
        return typeof id === "string" ? [{ id, doc }] : [];
      });
    } catch {
      return [];
    }
  }

  async set(path: string, doc: ChannelDoc, options: { timeoutMs?: number } = {}): Promise<void> {
    const response = await this.call(
      `/doc?path=${encodeURIComponent(path)}`,
      { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ doc: fromDoc(doc) }) },
      options.timeoutMs ?? 10_000,
    );
    await ensureOk(response, "set");
  }

  /**
   * A collection's documents. A Pond's content kinds go through the change feed (change-feed.ts): after the first read of a
   * Pond, listing it is one feed read, not a re-read of the whole kind. Every other collection, and any relay without a
   * feed, takes the plain list.
   */
  async list(collection: string): Promise<Array<{ id: string; doc: ChannelDoc }>> {
    return (await this.feed.list(collection)) ?? (await this.listPlain(collection));
  }

  /**
   * Several of a Pond's collections, and relay-owned plain documents by path, from one feed read (see `FeedMirror.listMany`).
   * Null when the caller should read them one by one.
   */
  async readMany(
    collections: string[],
    rawPaths: string[] = [],
  ): Promise<{ lists: Array<Array<{ id: string; doc: ChannelDoc }>>; raws: unknown[] } | null> {
    return this.feed.listMany(collections, rawPaths);
  }

  /** One `GET /changes` (relay feed.js): a page, or null when this relay or this caller has no feed (404, 400, 401, 403). */
  private async changes(pondId: string, since: number | "head"): Promise<FeedPage | null> {
    const response = await this.call(
      `/changes?pond=${encodeURIComponent(pondId)}&since=${since}`,
      { method: "GET" },
      10_000,
    );
    if ([400, 401, 403, 404].includes(response.status)) return null;
    await ensureOk(response, "changes");
    const body = (await response.json()) as Partial<FeedPage>;
    if (!Array.isArray(body.changes) || typeof body.next !== "number") return null;
    const changes = body.changes.flatMap((c) => {
      if (!c || typeof c.seq !== "number" || typeof c.kind !== "string" || typeof c.id !== "string") return [];
      const doc = c.doc === null ? null : toDoc(c.doc);
      // A relay-owned plain document (the page-out note) has no box: it travels as `raw`, never as a sealed document.
      if (c.doc !== null && !doc) {
        return c.kind === "roomnote" && typeof c.doc === "object"
          ? [{ seq: c.seq, kind: c.kind, id: c.id, doc: null, raw: c.doc }]
          : [];
      }
      return [{ seq: c.seq, kind: c.kind, id: c.id, doc }];
    });
    return { changes, next: body.next, more: body.more === true };
  }

  private async listPlain(collection: string): Promise<Array<{ id: string; doc: ChannelDoc }>> {
    const response = await this.call(`/list?prefix=${encodeURIComponent(collection)}`, { method: "GET" }, 10_000);
    await ensureOk(response, "list");
    const body = (await response.json()) as { items?: unknown };
    if (!Array.isArray(body.items)) return [];
    return body.items.flatMap((item: unknown) => {
      if (!item || typeof item !== "object") return [];
      const { id, doc } = item as { id?: unknown; doc?: unknown };
      const parsed = toDoc(doc);
      return typeof id === "string" && parsed ? [{ id, doc: parsed }] : [];
    });
  }

  async delete(path: string): Promise<void> {
    const response = await this.call(`/doc?path=${encodeURIComponent(path)}`, { method: "DELETE" }, 10_000);
    await ensureOk(response, "delete");
  }

  /** Keeps one sealed blob (relay `PUT /blob`, blobs.js). The bytes are already sealed; the relay never sees plaintext. */
  async putBlob(
    pondId: string,
    id: string,
    sealed: Buffer,
    ref: { kind: "room" | "rposts"; doc: string },
  ): Promise<void> {
    const query = `pond=${encodeURIComponent(pondId)}&id=${encodeURIComponent(id)}&kind=${ref.kind}&doc=${encodeURIComponent(ref.doc)}`;
    const response = await this.call(
      `/blob?${query}`,
      { method: "PUT", headers: { "content-type": "application/octet-stream" }, body: new Uint8Array(sealed) },
      60_000,
    );
    if (response.ok) return;
    const body = (await response.json().catch(() => ({}))) as { message?: unknown };
    throw new BlobRefused(
      response.status,
      typeof body.message === "string" && body.message
        ? body.message
        : response.status === 503
          ? "Pictures and files aren't available in the cloud yet."
          : "The cloud wouldn't keep that picture or file.",
    );
  }

  /** The sealed bytes of one blob (relay `GET /blob`), or null once the cloud has paged it out. */
  async getBlob(pondId: string, id: string): Promise<Buffer | null> {
    const response = await this.call(
      `/blob?pond=${encodeURIComponent(pondId)}&id=${encodeURIComponent(id)}`,
      { method: "GET" },
      60_000,
    );
    if (response.status === 404) return null;
    if (!response.ok) throw new BlobRefused(response.status, "Couldn't load that picture or file from the cloud.");
    return Buffer.from(await response.arrayBuffer());
  }

  /** The relay's `/ping`, for setup and tests: its answer or null. */
  async ping(): Promise<unknown | null> {
    try {
      const response = await this.call("/ping", { method: "GET" }, 10_000);
      return response.ok ? await response.json() : null;
    } catch {
      return null;
    }
  }

  /**
   * Calls `onChange` once now, whenever a notice names this path's collection (or a parent of it), after every
   * (re)connect, and every `pollMs` as a safety net. Says only *that* something may have changed.
   */
  watch(path: string, onChange: (source?: WatchSource) => void, options: CloudWatchOptions = {}): () => void {
    let stopped = false;
    let lastWake = Date.now();
    const wake = (source: WatchSource = "stream"): void => {
      lastWake = Date.now();
      if (!stopped) onChange(source);
    };
    const release = this.hub.add({ path, wake, options });
    this.startLive();
    const first = setTimeout(() => wake("first"), 0);
    first.unref?.();
    const poll = setInterval(() => {
      // Stream healthy: a notice carries the news, so the safety poll waits out the slower interval since the last wake.
      if (this.hub.healthy() && Date.now() - lastWake < this.healthyPollMs) return;
      wake("poll");
    }, options.pollMs ?? this.pollMs);
    poll.unref?.();
    return () => {
      stopped = true;
      clearTimeout(first);
      clearInterval(poll);
      release();
    };
  }

  /** Whether the stream is up and subscribed: a caller may then poll far less (the bridge's own safety pass does). */
  streamHealthy(): boolean {
    return this.hub.healthy();
  }

  private readonly inviteWatchers = new Set<() => void>();

  /**
   * Hears "an invitation of this account changed" from the live stream, and holds the stream open for it even when no Pond is
   * watched yet (an invited person has none). Returns the way to stop. No-op without `squeak-live` (the daemon's own refresh stays).
   */
  watchInvites(onChange: () => void): () => void {
    this.inviteWatchers.add(onChange);
    this.startLive();
    return () => void this.inviteWatchers.delete(onChange);
  }

  private readonly lastSeenCache = new Map<
    string,
    { at: number; rows: Array<{ accountId: string; at: number }> | null }
  >();

  /**
   * When each member of a Pond (by account id) was last on the live stream, from `squeak-live`'s own `GET /presence`: now
   * for one online, else the time it lapsed. null when `squeak-live` is not configured or does not answer (nothing is
   * guessed); held for 30 s per Pond so a Dashboard reading it often makes one request.
   */
  async memberLastSeen(pondId: string): Promise<Array<{ accountId: string; at: number }> | null> {
    const live = this.liveOptions;
    if (!live) return null;
    const held = this.lastSeenCache.get(pondId);
    if (held && Date.now() - held.at < 30_000) return held.rows;
    let rows: Array<{ accountId: string; at: number }> | null = null;
    try {
      const response = await (live.fetch ?? this.fetchImpl)(
        `${live.url.replace(/\/+$/, "")}/presence?pond=${encodeURIComponent(pondId)}`,
        {
          headers: { [this.liveHeader.name]: this.liveHeader.value, ...macClientHeaders() },
          signal: AbortSignal.timeout(5_000),
        },
      );
      if (response.ok) {
        const body = (await response.json().catch(() => null)) as { members?: unknown } | null;
        if (body && Array.isArray(body.members)) {
          rows = body.members.flatMap((m: unknown) => {
            const r = m as { userId?: unknown; online?: unknown; lastSeen?: unknown } | null;
            if (!r || typeof r.userId !== "string") return [];
            if (r.online === true) return [{ accountId: r.userId, at: Date.now() }];
            return typeof r.lastSeen === "number" && r.lastSeen > 0 ? [{ accountId: r.userId, at: r.lastSeen }] : [];
          });
        }
      }
    } catch {
      rows = null;
    }
    if (this.lastSeenCache.size > 200) this.lastSeenCache.clear();
    this.lastSeenCache.set(pondId, { at: Date.now(), rows });
    return rows;
  }

  /** The live stream's state ("live" / "reconnecting"); null when `squeak-live` is not configured (poll only). */
  liveState(): LiveState | null {
    return this.liveOptions ? (this.liveClient?.state ?? "reconnecting") : null;
  }

  /**
   * Starts the one live stream of this Mac (once; with the first watcher). A notice reads the change feed from the cursor
   * `FeedMirror` already holds and wakes the watchers of that Pond, which list through the mirror as before.
   */
  private startLive(): void {
    const live = this.liveOptions;
    if (!live || this.liveClient) return;
    const client = new LiveClient({
      baseUrl: live.url,
      headers: { [this.liveHeader.name]: this.liveHeader.value, ...macClientHeaders() },
      deviceId: live.deviceId,
      ponds: () => this.hub.channels(),
      changes: (pondId, since) => this.changes(pondId, since),
      onChanges: (pondId) => this.hub.wakeChannel(pondId),
      onRemoved: (pondId) => this.hub.wakeChannel(pondId),
      onInvites: () => this.inviteWatchers.forEach((watch) => watch()),
      onState: (state) => {
        // Down: the 30 s feed poll wakes the watchers; live again: everything missed was read once at the hello.
        live.onState?.(state);
      },
      cursors: this.feed.cursors,
      ...(live.fetch ? { fetch: live.fetch } : {}),
      ...(live.pollMs !== undefined ? { pollMs: live.pollMs } : {}),
      ...(live.handoverMs !== undefined ? { handoverMs: live.handoverMs } : {}),
      ...(live.retryMinMs !== undefined ? { retryMinMs: live.retryMinMs } : {}),
      ...(live.retryMaxMs !== undefined ? { retryMaxMs: live.retryMaxMs } : {}),
    });
    this.liveClient = client;
    client.start();
  }

  /** Stops the subscriber (a store that is being replaced); watchers still registered get no more notices. */
  close(): void {
    this.liveClient?.stop();
    this.liveClient = null;
    this.hub.clear();
  }

  private async call(route: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    const response = await this.fetchImpl(`${this.base}${route}`, {
      ...init,
      headers: {
        ...(init.headers as Record<string, string> | undefined),
        [this.header.name]: this.header.value,
        ...macClientHeaders(),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    updateGate.see(response);
    if (response.status === 401) this.onUnauthorized?.();
    return response;
  }
}

interface Watcher {
  path: string;
  wake: (source?: WatchSource) => void;
  options: CloudWatchOptions;
}

/** The channel id inside a watched path ("channels/<id>/..."), or null. */
function channelOfPath(path: string): string | null {
  const parts = path.replace(/^\/+/, "").split("/");
  return parts[0] === "channels" && parts[1] ? parts[1] : null;
}

/**
 * The watchers of a store. It wakes them on a live notice (`squeak-live`) and opens nothing itself: no Data Streams socket,
 * no token (ADR 0012, issue #839). Without live the callers' safety poll is the only wake.
 */
class WatcherSet {
  private readonly watchers = new Set<Watcher>();
  private running = false;

  constructor(private readonly liveHealthy: () => boolean) {}

  healthy(): boolean {
    return this.running && this.liveHealthy();
  }

  /** The channel ids every watcher names: the Ponds this Mac watches. */
  channels(): string[] {
    const ids = new Set<string>();
    for (const watcher of this.watchers) {
      const id = channelOfPath(watcher.path);
      if (id) ids.add(id);
    }
    return [...ids];
  }

  /** A change in this Pond was read from the feed: its watchers list again (through the mirror). */
  wakeChannel(channel: string): void {
    for (const watcher of [...this.watchers]) if (channelOfPath(watcher.path) === channel) watcher.wake("stream");
  }

  add(watcher: Watcher): () => void {
    this.watchers.add(watcher);
    this.running = true;
    return () => {
      this.watchers.delete(watcher);
      if (this.watchers.size === 0) this.running = false;
    };
  }

  clear(): void {
    this.running = false;
  }
}

function fromDoc(doc: ChannelDoc): Record<string, unknown> {
  const body: Record<string, unknown> = { box: doc.box };
  if (doc.sig !== undefined) body.sig = doc.sig;
  if (doc.device !== undefined) body.device = doc.device;
  if (doc.at !== undefined) body.at = Math.trunc(doc.at);
  return body;
}

function toDoc(value: unknown): ChannelDoc | null {
  if (!value || typeof value !== "object") return null;
  const fields = value as Record<string, unknown>;
  if (typeof fields.box !== "string") return null;
  const doc: ChannelDoc = { box: fields.box };
  if (typeof fields.sig === "string") doc.sig = fields.sig;
  if (typeof fields.device === "string") doc.device = fields.device;
  if (typeof fields.at === "number") doc.at = fields.at;
  if (typeof fields.seq === "number" && Number.isInteger(fields.seq) && fields.seq > 0) doc.seq = fields.seq;
  return doc;
}

async function ensureOk(response: Response, verb: string): Promise<void> {
  if (!response.ok) {
    // Never the body: the relay answers a wrong key with a bare 401, and a body could carry anything.
    throw new Error(`catalyst ${verb} failed: ${response.status}`);
  }
}
