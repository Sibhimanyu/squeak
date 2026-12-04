// The web's own-Mac view on `squeak-live` (docs/cloud-layer.md, "Live notices"; ADR 0012): one Server-Sent Events stream
// (`GET /live?channel=<id>`) in place of the shared Data Streams socket. A notice is `{channel, seq, kind}` and carries no
// content. It triggers ONE read of the channel's change feed from this view's cursor (`GET /changes?pond=<id>&since=<seq>`),
// then the listeners re-read what they show. A notice at or below the cursor is dropped, so the two streams that overlap at a
// handover (and a replayed notice) cost nothing. The platform ends a response at about 45 s, so the service closes at 40 s and
// the next stream opens at 35 s. While no stream is open the listeners are woken every `pollMs`, as the old path did.
// Same stream machinery as `live.ts` (Pond notices); this one is for a Mac's own channel.

import type { FetchLike } from "./client.js";

export const HANDOVER_MS = 35_000;
const STALL_MS = 45_000;
const MAX_ROUNDS = 20;

export interface FeedPage {
  next: number;
  more: boolean;
}

export interface ChannelLiveOptions {
  /** The `squeak-live` base URL. */
  base: string;
  /** What proves who is calling: `x-squeak-account` (the linked account's token) or `x-squeak-mac-key`, as the relay's rules say. */
  headers: Record<string, string>;
  /** Stable per browser tab (the service tells devices apart by it). */
  deviceId: string;
  /** The own-Mac channels to watch. */
  channels(): string[];
  /** One page of the channel's feed after `since` (a seq, or "head"). Throws when there is no feed. */
  readFeed(channel: string, since: number | "head"): Promise<FeedPage>;
  /** Something may have changed: re-read what is shown. */
  wake(info: { kind: "change" | "poll"; channel?: string }): void;
  onOpen?(): void;
  onError?(error: Error): void;
  pollMs?: number;
  handoverMs?: number;
  stallMs?: number;
  retryMinMs?: number;
  retryMaxMs?: number;
  fetch?: FetchLike;
  random?: () => number;
}

interface Stream {
  abort: AbortController;
  handover: ReturnType<typeof setTimeout> | undefined;
  stall: ReturnType<typeof setTimeout> | undefined;
}

export function watchChannelLive(o: ChannelLiveOptions): { stop(): void } {
  const fetchFn: FetchLike = o.fetch ?? ((url, init) => fetch(url, init));
  const random = o.random ?? Math.random;
  const pollMs = o.pollMs ?? 60_000;
  const handoverMs = o.handoverMs ?? HANDOVER_MS;
  const stallMs = o.stallMs ?? STALL_MS;
  const retryMinMs = o.retryMinMs ?? 1_000;
  const retryMaxMs = o.retryMaxMs ?? 30_000;
  let stopped = false;
  let current: Stream | null = null;
  let pending: Stream | null = null;
  let retryMs = retryMinMs;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let poll: ReturnType<typeof setInterval> | null = null;
  let wasDown = true;
  /** channel -> the highest seq this view has read the feed up to. */
  const cursors = new Map<string, number>();
  /** channel -> the highest seq a notice announced; a read in flight is followed by another while this is ahead of the cursor. */
  const announced = new Map<string, number>();
  const reading = new Set<string>();

  const fire = (info: { kind: "change" | "poll"; channel?: string }): void => {
    if (!stopped) o.wake(info);
  };
  const startPoll = (): void => {
    if (!poll) poll = setInterval(() => fire({ kind: "poll" }), pollMs);
  };
  const stopPoll = (): void => {
    if (poll) clearInterval(poll);
    poll = null;
  };
  const close = (s: Stream | null): void => {
    if (!s) return;
    clearTimeout(s.handover);
    clearTimeout(s.stall);
    s.abort.abort();
  };

  /**
   * Reads the feed for `channel` from its cursor and wakes the listeners; one read per notice (more only while a page says
   * `more`, or a newer notice arrived during the read). With no cursor yet it asks for the head first. A failed read (no feed)
   * forgets the cursor and still wakes: the listeners re-read what they show, so nothing is missed, only slower.
   */
  async function catchUp(channel: string): Promise<void> {
    if (reading.has(channel)) return;
    reading.add(channel);
    try {
      for (let round = 0; round < MAX_ROUNDS && !stopped; round++) {
        const since = cursors.get(channel);
        const page = await o.readFeed(channel, since === undefined ? "head" : since);
        cursors.set(channel, Math.max(cursors.get(channel) ?? 0, page.next));
        fire({ kind: "change", channel });
        if (since !== undefined && page.next <= since) break; // no progress: the feed has not caught up with the notice yet
        if (page.more) continue;
        if ((announced.get(channel) ?? 0) <= (cursors.get(channel) ?? 0)) break;
      }
    } catch {
      cursors.delete(channel);
      fire({ kind: "change", channel });
    } finally {
      reading.delete(channel);
    }
  }

  const notice = (data: string): void => {
    let d: { channel?: unknown; seq?: unknown };
    try {
      d = JSON.parse(data) as typeof d;
    } catch {
      return;
    }
    if (!d || typeof d.channel !== "string" || typeof d.seq !== "number" || !Number.isInteger(d.seq)) return;
    if (!o.channels().includes(d.channel)) return;
    if (d.seq <= (cursors.get(d.channel) ?? 0)) return; // already read: a replay, or the second stream of a handover
    announced.set(d.channel, Math.max(announced.get(d.channel) ?? 0, d.seq));
    void catchUp(d.channel);
  };

  const hello = (s: Stream): void => {
    if (current !== s) {
      close(current);
      current = s;
    }
    if (pending === s) pending = null;
    retryMs = retryMinMs;
    stopPoll();
    o.onOpen?.();
    // After being down (or the first time) one read catches up on anything missed; a handover needs none.
    if (wasDown) {
      wasDown = false;
      for (const c of o.channels()) void catchUp(c);
    }
  };

  const down = (): void => {
    if (stopped || current || pending) return;
    wasDown = true;
    startPoll();
    if (retryTimer) return;
    retryTimer = setTimeout(
      () => {
        retryTimer = null;
        open();
      },
      retryMs * (0.5 + random()),
    );
    retryMs = Math.min(retryMs * 2, retryMaxMs);
  };
  const lost = (s: Stream, error?: Error): void => {
    close(s);
    if (pending === s) pending = null;
    if (current === s) current = null;
    if (error) o.onError?.(error);
    down();
  };

  function open(): void {
    if (stopped) return;
    const ids = o.channels();
    if (ids.length === 0) return;
    const s: Stream = { abort: new AbortController(), handover: undefined, stall: undefined };
    pending = s;
    s.handover = setTimeout(() => {
      if (current === s && !pending) open();
    }, handoverMs);
    const watch = (): void => {
      clearTimeout(s.stall);
      s.stall = setTimeout(() => lost(s, new Error("stream stalled")), stallMs);
    };
    watch();
    const query = ids.map((c) => `channel=${encodeURIComponent(c)}`).join("&");
    void (async () => {
      try {
        const res = await fetchFn(`${o.base.replace(/\/+$/, "")}/live?${query}`, {
          headers: { ...o.headers, "x-squeak-device": o.deviceId, accept: "text/event-stream" },
          credentials: "omit",
          signal: s.abort.signal,
        });
        if (!res.ok || !res.body) return lost(s, new Error(`live ${res.status}`));
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          watch();
          buffer += decoder.decode(value, { stream: true });
          let cut: number;
          while ((cut = buffer.indexOf("\n\n")) >= 0) {
            const block = buffer.slice(0, cut);
            buffer = buffer.slice(cut + 2);
            const name = /^event:\s*(.+)$/m.exec(block)?.[1]?.trim();
            const data = /^data:\s*(.+)$/m.exec(block)?.[1];
            if (name === "hello") hello(s);
            else if (name === "notice" && data) notice(data);
          }
        }
      } catch {
        // an aborted or failed stream is handled below
      }
      if (current === s || pending === s) lost(s);
    })();
  }

  startPoll();
  open();
  return {
    stop() {
      stopped = true;
      close(current);
      close(pending);
      current = pending = null;
      stopPoll();
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
    },
  };
}
