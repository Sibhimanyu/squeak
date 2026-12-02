// The web's side of the Room's live signals (spec 19.10): who is here, who is typing, and how far this person has read. Two
// services answer: `squeak-live` (POST /here, POST /typing, GET /signals, and the `here` / `typing` stream events) and the
// relay (GET/PUT /ponds/<id>/read, PUT /ponds/<id>/notified; docs/remote-channel.md, "Room read marker, presence and
// typing"). Every call is best effort: a failure answers null and the Room carries on with its local marker and no avatars.
// Nothing here is used until the Pond's documents carry thread fields (`threadsOn`), so a Pond without the flag makes no request.

import type { PondData } from "../pond/feed.js";
import { ACCOUNT_HEADER, type FetchLike } from "./client.js";

export const HERE_EVERY_MS = 20_000;
export const TYPING_EVERY_MS = 3_000;
export const READ_EVERY_MS = 2_000;
/** Used until `GET /signals` or an event says otherwise. */
const DEFAULT_HERE_TTL = 30_000;
const DEFAULT_TYPING_TTL = 6_000;

/** A stream event about a Pond's Room (`here {pond,user,ttlMs}` / `typing {pond,user}`). */
export interface SignalEvent {
  kind: "here" | "typing";
  pond: string;
  user: string;
  ttlMs?: number;
}

/** The daemon writes these fields only with flag `roomPostThreads` on: their presence is how the web knows to use the routes. */
export function threadsOn(data: Pick<PondData, "posts" | "tasks"> | null | undefined): boolean {
  if (!data) return false;
  return (
    data.posts.some(
      (p) => p.threadOf !== null || p.editedAt !== null || p.deletedAt !== null || Object.keys(p.reactions).length > 0,
    ) || data.tasks.some((t) => t.replyCount > 0 || t.lastReply !== null)
  );
}

/** The ids whose entry is still alive at `now`. */
export function liveIds(entries: ReadonlyMap<string, number>, now: number): string[] {
  return [...entries].filter(([, until]) => until > now).map(([id]) => id);
}

/** What to do with a wish to record `want` as read: send now, wait (a trailing send follows), or nothing (never backwards). */
export function readPlan(held: number, want: number, sinceLastMs: number): "send" | "wait" | "skip" {
  if (want <= held) return "skip";
  return sinceLastMs >= READ_EVERY_MS ? "send" : "wait";
}

/** Whether a typing signal is due (at most one per `TYPING_EVERY_MS`). */
export const typingDue = (sinceLastMs: number): boolean => sinceLastMs >= TYPING_EVERY_MS;

export interface Markers {
  readUpTo: number | null;
  notifiedUpTo: number | null;
}

export interface SignalsApiOptions {
  liveBase: string;
  relayBase: string;
  token: string;
  deviceId?: string;
  fetch?: FetchLike;
}

const int = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** The raw calls; each answers null or false when the service does not. */
export function createSignalsApi(o: SignalsApiOptions) {
  const fetchFn: FetchLike = o.fetch ?? ((url, init) => fetch(url, init));
  const live = o.liveBase.replace(/\/+$/, "");
  const relay = o.relayBase.replace(/\/+$/, "");
  const headers = (json = false): Record<string, string> => ({
    [ACCOUNT_HEADER]: o.token,
    ...(o.deviceId ? { "x-squeak-device": o.deviceId } : {}),
    ...(json ? { "content-type": "application/json" } : {}),
  });
  const call = async (url: string, method: string, body?: unknown): Promise<unknown> => {
    try {
      const res = await fetchFn(url, {
        method,
        headers: headers(body !== undefined),
        credentials: "omit",
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      if (!res.ok) return null;
      if (res.status === 204) return {};
      return (await res.json()) as unknown;
    } catch {
      return null;
    }
  };
  const marker = async (pond: string, route: string, key: string, value: number): Promise<number | null> => {
    const url = `${relay}/ponds/${encodeURIComponent(pond)}/${route}`;
    const body = (await call(url, "PUT", { [key]: value })) as Record<string, unknown> | null;
    return body ? int(body[key]) : null;
  };
  return {
    async signals(pond: string) {
      const b = (await call(`${live}/signals?pond=${encodeURIComponent(pond)}`, "GET")) as Record<
        string,
        unknown
      > | null;
      if (!b) return null;
      return {
        here: strings(b["here"]),
        typing: strings(b["typing"]),
        hereTtlMs: int(b["hereTtlMs"]) ?? DEFAULT_HERE_TTL,
        typingTtlMs: int(b["typingTtlMs"]) ?? DEFAULT_TYPING_TTL,
      };
    },
    async here(pond: string): Promise<boolean> {
      return (await call(`${live}/here`, "POST", { pond })) !== null;
    },
    async typing(pond: string): Promise<boolean> {
      return (await call(`${live}/typing`, "POST", { pond })) !== null;
    },
    async markers(pond: string): Promise<Markers | null> {
      const b = (await call(`${relay}/ponds/${encodeURIComponent(pond)}/read`, "GET")) as Record<
        string,
        unknown
      > | null;
      return b ? { readUpTo: int(b["readUpTo"]), notifiedUpTo: int(b["notifiedUpTo"]) } : null;
    },
    putRead: (pond: string, seq: number) => marker(pond, "read", "readUpTo", seq),
    putNotified: (pond: string, seq: number) => marker(pond, "notified", "notifiedUpTo", seq),
  };
}
export type SignalsApi = ReturnType<typeof createSignalsApi>;

export interface PondSignalsOptions {
  pond: string;
  api: SignalsApi;
  now?: () => number;
}

export interface SignalView {
  /** Account ids of who is here now and who is typing now (this person included; the view leaves them out). */
  here: string[];
  typing: string[];
}

/** One Pond's signals: the expiring "here" and "typing" sets, and the throttled sends. */
export function createPondSignals(o: PondSignalsOptions) {
  const now = o.now ?? Date.now;
  const here = new Map<string, number>();
  const typing = new Map<string, number>();
  const listeners = new Set<() => void>();
  let view: SignalView = { here: [], typing: [] };
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let lastTyping = -Infinity;
  let heldRead = -1;
  let wantedRead = -1;
  let lastRead = -Infinity;
  let readTimer: ReturnType<typeof setTimeout> | null = null;
  let heldNotified = -1;

  const sweep = (): void => {
    timer = null;
    const at = now();
    const next: SignalView = { here: liveIds(here, at), typing: liveIds(typing, at) };
    if (next.here.join() !== view.here.join() || next.typing.join() !== view.typing.join()) {
      view = next;
      listeners.forEach((l) => l());
    }
    const soonest = Math.min(...[...here.values(), ...typing.values()].filter((u) => u > at));
    if (!stopped && Number.isFinite(soonest)) timer = setTimeout(sweep, soonest - at + 1);
  };
  const set = (map: Map<string, number>, user: string, ttl: number): void => {
    map.set(user, now() + ttl);
    if (timer) clearTimeout(timer);
    sweep();
  };
  const sendRead = (): void => {
    readTimer = null;
    if (stopped || wantedRead <= heldRead) return;
    const seq = wantedRead;
    lastRead = now();
    heldRead = seq;
    void o.api.putRead(o.pond, seq);
  };

  return {
    view: (): SignalView => view,
    subscribe(l: () => void): () => void {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    /** A stream event. */
    push(ev: SignalEvent): void {
      if (ev.kind === "here") set(here, ev.user, ev.ttlMs ?? DEFAULT_HERE_TTL);
      else set(typing, ev.user, DEFAULT_TYPING_TTL);
    },
    /** The state a Room starts from: `GET /signals`. */
    async load(): Promise<void> {
      const s = await o.api.signals(o.pond);
      if (!s || stopped) return;
      for (const u of s.here) set(here, u, s.hereTtlMs);
      for (const u of s.typing) set(typing, u, s.typingTtlMs);
    },
    sendHere: (): Promise<boolean> => o.api.here(o.pond),
    /** The person is typing: at most one send per `TYPING_EVERY_MS`. */
    sendTyping(): void {
      if (stopped || !typingDue(now() - lastTyping)) return;
      lastTyping = now();
      void o.api.typing(o.pond);
    },
    markers: (): Promise<Markers | null> => o.api.markers(o.pond),
    /** The reader reached the bottom at `seq`: monotonic, throttled, with a trailing send for the newest value. */
    markRead(seq: number): void {
      const plan = readPlan(heldRead, seq, now() - lastRead);
      if (plan === "skip") return;
      wantedRead = Math.max(wantedRead, seq);
      if (plan === "send") sendRead();
      else if (!readTimer) readTimer = setTimeout(sendRead, READ_EVERY_MS);
    },
    /** A mention up to `seq` has been shown: say so once, never backwards. */
    markNotified(seq: number): void {
      if (seq <= heldNotified) return;
      heldNotified = seq;
      void o.api.putNotified(o.pond, seq);
    },
    stop(): void {
      stopped = true;
      if (timer) clearTimeout(timer);
      if (readTimer) clearTimeout(readTimer);
      listeners.clear();
    },
  };
}
export type PondSignals = ReturnType<typeof createPondSignals>;

/** One `PondSignals` per Pond, created on first use, and the place stream events are routed to. */
export function createSignalsHub(o: SignalsApiOptions & { now?: () => number }) {
  const api = createSignalsApi(o);
  const ponds = new Map<string, PondSignals>();
  return {
    pond(pond: string): PondSignals {
      let s = ponds.get(pond);
      if (!s) {
        s = createPondSignals({ pond, api, ...(o.now ? { now: o.now } : {}) });
        ponds.set(pond, s);
      }
      return s;
    },
    push: (ev: SignalEvent): void => ponds.get(ev.pond)?.push(ev),
    stop(): void {
      ponds.forEach((s) => s.stop());
      ponds.clear();
    },
  };
}
export type SignalsHub = ReturnType<typeof createSignalsHub>;
