// @vitest-environment jsdom
// Spec 19.10 in the page: avatars, the typing line, the relay's marker placing "New", mention notices, and no requests without the flag.
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Booted, bootApp, makePond, newWorld, poll, until } from "./harness.js";
import { TOKEN } from "./helpers.js";

let app: Booted | null = null;
let world: ReturnType<typeof newWorld>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  world = newWorld();
  localStorage.clear();
});
afterEach(() => {
  app?.unmount();
  app = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Mac = ReturnType<typeof makePond>["mac"];
const q = <T extends Element = HTMLElement>(sel: string): T | null => app!.root.querySelector<T>(sel);
const post = (mac: Mac, seq: number, id: string, text: string, extra: Record<string, unknown> = {}) =>
  mac.put("room", id, {
    v: 1,
    seq,
    id,
    author: { kind: "person", id: "dev", name: "Dev" },
    kind: "message",
    level: "room",
    text,
    at: Date.now() - 600_000 + seq * 1000,
    ...extra,
  });

interface Svc {
  calls: { url: string; method: string; body: unknown }[];
  markers: { readUpTo: number | null; notifiedUpTo: number | null; fail: boolean };
  send(event: string, data: object): void;
}
function service(): { svc: Svc; fetchFn: typeof fetch } {
  const enc = new TextEncoder();
  let stream: ReadableStreamDefaultController<Uint8Array> | null = null;
  const svc: Svc = {
    calls: [],
    markers: { readUpTo: null, notifiedUpTo: null, fail: false },
    send: (event, data) => stream?.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)),
  };
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (url.includes("/live?") || url.endsWith("/live"))
      return new Response(new ReadableStream<Uint8Array>({ start: (c) => void (stream = c) }), { status: 200 });
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    svc.calls.push({ url, method, body });
    if (url.includes("/presence")) return new Response(JSON.stringify({ members: [] }));
    if (url.includes("/signals"))
      return new Response(JSON.stringify({ here: [], typing: [], hereTtlMs: 30000, typingTtlMs: 6000 }));
    if (url.endsWith("/read") && method === "GET") {
      if (svc.markers.fail) return new Response("no", { status: 500 });
      return new Response(JSON.stringify(svc.markers));
    }
    if (method === "PUT") return new Response(JSON.stringify(body));
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch;
  return { svc, fetchFn };
}
const signalCalls = (svc: Svc) => svc.calls.filter((c) => /\/(signals|here|typing|read|notified)(\?|$)/.test(c.url));

async function open(fill: (mac: Mac) => void, fetchFn: typeof fetch): Promise<Mac> {
  const setup = makePond(world.state, { pondId: "p-green", name: "greenroom", role: "member" });
  world.state.overviews[TOKEN] = { ponds: [setup.summary], invitations: [] };
  fill(setup.mac);
  app = bootApp(world, { hash: "#/ponds/p-green/room", liveFetch: fetchFn });
  await until(() => world.state.ponds["p-green"]!.requests.length > 0, "the device request");
  setup.mac.approveRequests();
  await poll();
  await until(() => !q('[data-state="connecting"]'), "access");
  return setup.mac;
}
const threaded = (mac: Mac) => {
  post(mac, 1, "a1", "old");
  post(mac, 2, "r1", "a reply", { threadOf: "a1" });
};

describe("live signals on the web (19.10)", () => {
  it("makes no signals request when the documents carry no thread fields", async () => {
    const { svc, fetchFn } = service();
    await open((mac) => post(mac, 1, "a1", "hello"), fetchFn);
    await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)));
    expect(signalCalls(svc)).toEqual([]);
  });

  it("shows who is here as an avatar and who is typing as a line", async () => {
    const { svc, fetchFn } = service();
    await open(threaded, fetchFn);
    await until(() => signalCalls(svc).some((c) => c.url.endsWith("/here")), "the here ping");
    expect(q("[data-here]")).toBeNull();
    await act(async () => {
      svc.send("here", { pond: "p-green", user: "u-sibhi", ttlMs: 30000 });
      svc.send("typing", { pond: "p-green", user: "u-sibhi" });
    });
    await until(() => q("[data-here]"), "the avatar");
    expect(q("[data-here]")!.getAttribute("aria-label")).toBe("Here now: Sibhi");
    expect(q("[data-typing]")!.textContent).toBe("Sibhi is typing…");
  });

  it("sends typing while the person types, throttled", async () => {
    const { svc, fetchFn } = service();
    await open(threaded, fetchFn);
    const box = q<HTMLTextAreaElement>('textarea[aria-label="Message the Room"]')!;
    for (const v of ["h", "he", "hel"])
      act(() => {
        box.value = v;
        box.dispatchEvent(new Event("input", { bubbles: true }));
      });
    expect(svc.calls.filter((c) => c.url.endsWith("/typing"))).toHaveLength(1);
  });

  it("places New from the relay's readUpTo and PUTs a larger value at the bottom", async () => {
    const { svc, fetchFn } = service();
    let seen = 0;
    await open((mac) => {
      post(mac, 1, "a1", "old");
      seen = mac.seq();
      svc.markers.readUpTo = seen;
      post(mac, 2, "a2", "fresh");
      post(mac, 3, "r1", "a reply", { threadOf: "a1" });
    }, fetchFn);
    await until(() => q(".unread-divider"), "the divider");
    const kids = [...q("ol")!.children].map((e) => e.getAttribute("data-post") ?? e.getAttribute("data-unread"));
    expect(kids).toEqual(["a1", "", "a2"]);
    await until(() => svc.calls.some((c) => c.method === "PUT"), "the read PUT");
    const put = svc.calls.find((c) => c.method === "PUT" && c.url.endsWith("/read"))!;
    expect((put.body as { readUpTo: number }).readUpTo).toBeGreaterThan(seen);
  });

  it("falls back to this browser's marker, with no error shown, when the relay fails", async () => {
    const { svc, fetchFn } = service();
    svc.markers.fail = true;
    await open((mac) => {
      post(mac, 1, "a1", "old");
      localStorage.setItem("squeak.room.seen.p-green", String(mac.seq()));
      post(mac, 2, "a2", "fresh");
      post(mac, 3, "r1", "a reply", { threadOf: "a1" });
    }, fetchFn);
    await until(() => q(".unread-divider"), "the divider from the local marker");
    expect(q('[role="alert"]')).toBeNull();
  });

  it("notifies a mention once and PUTs notifiedUpTo; a mention already notified stays quiet", async () => {
    const made: [string, NotificationOptions | undefined][] = [];
    vi.stubGlobal(
      "Notification",
      class {
        static permission = "granted";
        constructor(t: string, o?: NotificationOptions) {
          made.push([t, o]);
        }
      },
    );
    const { svc, fetchFn } = service();
    await open((mac) => {
      threaded(mac);
      post(mac, 3, "m1", "hey @Asha can you look");
    }, fetchFn);
    await until(() => svc.calls.some((c) => c.url.endsWith("/notified")), "the notified PUT");
    expect(made).toHaveLength(1);
    expect(made[0]![0]).toBe("Dev mentioned you in greenroom");
    expect(q('[data-post="m1"]')!.className).toContain("mentions-me");
    expect(svc.calls.filter((c) => c.url.endsWith("/notified"))).toHaveLength(1);
  });

  it("does not notify a mention at or below notifiedUpTo, and never asks for permission", async () => {
    const made: unknown[] = [];
    const ask = vi.fn();
    vi.stubGlobal(
      "Notification",
      class {
        static permission = "granted";
        static requestPermission = ask;
        constructor() {
          made.push(1);
        }
      },
    );
    const { svc, fetchFn } = service();
    svc.markers.notifiedUpTo = 999;
    await open((mac) => {
      threaded(mac);
      post(mac, 3, "m1", "hey @Asha can you look");
    }, fetchFn);
    await until(() => svc.calls.some((c) => c.url.endsWith("/read") && c.method === "GET"), "the marker read");
    await act(async () => void (await vi.advanceTimersByTimeAsync(100)));
    expect(made).toHaveLength(0);
    expect(ask).not.toHaveBeenCalled();
    expect(svc.calls.some((c) => c.url.endsWith("/notified"))).toBe(false);
  });
});
