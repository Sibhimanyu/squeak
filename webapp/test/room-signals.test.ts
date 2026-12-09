// Spec 19.10, the relay side: the expiring here/typing sets, the throttled sends, the monotonic read marker and failure fallbacks.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPondSignals, createSignalsApi } from "../src/relay/room-signals.js";
import { mentionsToNotify } from "../src/pond/unread.js";

interface Call {
  url: string;
  method: string;
  body: unknown;
}
function fakeService(opts: { fail?: boolean; read?: Record<string, unknown> } = {}) {
  const calls: Call[] = [];
  const fetchFn = async (url: string, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (opts.fail) throw new Error("offline");
    if (url.includes("/signals"))
      return new Response(JSON.stringify({ here: ["u2"], typing: [], hereTtlMs: 30_000, typingTtlMs: 6_000 }));
    if (url.endsWith("/read") && method === "GET")
      return new Response(JSON.stringify(opts.read ?? { readUpTo: 4, notifiedUpTo: 2 }));
    if (method === "PUT")
      return new Response(JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(String(init!.body))))));
    return new Response(null, { status: 204 });
  };
  return { calls, fetchFn };
}
const make = (svc: ReturnType<typeof fakeService>) => {
  const api = createSignalsApi({
    liveBase: "https://live.test",
    relayBase: "https://relay.test/x",
    token: "tok",
    fetch: svc.fetchFn,
  });
  return createPondSignals({ pond: "p1", api });
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("here and typing", () => {
  it("a here event shows the person and it expires after its ttl", () => {
    const s = make(fakeService());
    s.push({ kind: "here", pond: "p1", user: "u2", ttlMs: 30_000 });
    expect(s.view().here).toEqual(["u2"]);
    vi.advanceTimersByTime(29_000);
    expect(s.view().here).toEqual(["u2"]);
    vi.advanceTimersByTime(2_000);
    expect(s.view().here).toEqual([]);
  });
  it("a typing event lasts 6 s and a fresh one renews it", () => {
    const s = make(fakeService());
    s.push({ kind: "typing", pond: "p1", user: "u2" });
    vi.advanceTimersByTime(5_000);
    s.push({ kind: "typing", pond: "p1", user: "u2" });
    vi.advanceTimersByTime(5_000);
    expect(s.view().typing).toEqual(["u2"]);
    vi.advanceTimersByTime(1_500);
    expect(s.view().typing).toEqual([]);
  });
  it("starts from GET /signals, and tells subscribers when the set changes", async () => {
    const s = make(fakeService());
    const seen: string[][] = [];
    s.subscribe(() => seen.push(s.view().here));
    await s.load();
    expect(s.view().here).toEqual(["u2"]);
    vi.advanceTimersByTime(31_000);
    expect(seen).toEqual([["u2"], []]);
  });
});

describe("the read marker", () => {
  it("reads both markers, and PUTs a larger readUpTo, never a smaller or equal one", async () => {
    const svc = fakeService();
    const s = make(svc);
    expect(await s.markers()).toEqual({ readUpTo: 4, notifiedUpTo: 2 });
    s.markRead(6);
    s.markRead(5);
    s.markRead(6);
    vi.advanceTimersByTime(2_500);
    s.markRead(9);
    const puts = svc.calls.filter((c) => c.method === "PUT");
    expect(puts.map((c) => c.body)).toEqual([{ readUpTo: 6 }, { readUpTo: 9 }]);
    expect(puts[0]!.url).toBe("https://relay.test/x/ponds/p1/read");
  });
  it("notifies only mentions newer than what was notified and read, others' posts only", () => {
    const rows = [
      { seq: 3, mine: false },
      { seq: 6, mine: false },
      { seq: 8, mine: true },
      { seq: 9, mine: false },
    ];
    expect(mentionsToNotify(rows, 5, 4).map((r) => r.seq)).toEqual([6, 9]);
    expect(mentionsToNotify(rows, 9, null)).toEqual([]);
  });
});
