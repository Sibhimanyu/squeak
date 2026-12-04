import { afterEach, describe, expect, it, vi } from "vitest";

import type { Activity } from "../fleet/activity.js";
import {
  LIVE_PART_STEPS,
  LIVE_STEPS,
  liveHandle,
  LiveTurnPublisher,
  liveTurnPartDoc,
  liveTurnTag,
  type LiveTurn,
  type LiveTurnPart,
} from "./live-turn.js";

afterEach(() => {
  vi.useRealTimers();
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 5));

const KEY = "native:chat-1";
const HANDLE = liveHandle(KEY);

function steps(from: number, to: number, text = (i: number) => `step ${i}`) {
  return Array.from({ length: to - from }, (_, j) => ({ kind: "thinking" as const, text: text(from + j), at: null }));
}

/** The newest `LIVE_STEPS` of a turn that has had `total` steps. */
function turnOf(total: number, text?: (i: number) => string): Activity {
  const first = Math.max(0, total - LIVE_STEPS);
  return { total, steps: steps(first, total, text) };
}

function setup(options: { cap?: boolean } = {}) {
  let cap = options.cap ?? true;
  let activity: Activity = turnOf(25);
  let turnId: string | null = "turn-a";
  const docs = new Map<string, unknown>();
  const log: string[] = [];
  let bytes = 0;
  let failPage: ((doc: string) => boolean) | null = null;
  const publisher = new LiveTurnPublisher({
    read: () => ({ activity, working: true, turnId }),
    parts: () => cap,
    write: async (handle, turn) => {
      log.push(`head`);
      bytes += JSON.stringify(turn).length;
      docs.set(handle, turn);
    },
    writePart: async (doc, part) => {
      if (failPage?.(doc)) throw new Error("boom");
      log.push(`put ${doc}`);
      bytes += JSON.stringify(part).length;
      docs.set(doc, part);
    },
    deletePart: async (doc) => {
      log.push(`del ${doc}`);
      docs.delete(doc);
    },
    listParts: async (handle) => [...docs.keys()].filter((id) => id.startsWith(`${handle}-p`)),
    clear: async (handle) => {
      docs.delete(handle);
    },
  });
  return {
    publisher,
    docs,
    log,
    get bytes() {
      return bytes;
    },
    setActivity: (next: Activity) => (activity = next),
    setTurnId: (next: string | null) => (turnId = next),
    setCap: (next: boolean) => (cap = next),
    failWhen: (fn: ((doc: string) => boolean) | null) => (failPage = fn),
    head: () => docs.get(HANDLE) as LiveTurn,
    page: (turn: string, k: number) => docs.get(liveTurnPartDoc(HANDLE, turn, k)) as LiveTurnPart | undefined,
    pageIds: () => [...docs.keys()].filter((id) => id.startsWith(`${HANDLE}-p`)).sort(),
  };
}

describe("live turn in parts", () => {
  it("without the cap the turn is one document, exactly as before", async () => {
    const t = setup({ cap: false });
    t.publisher.watch(KEY);
    await vi.waitFor(() => expect(t.head()).toBeDefined());
    expect(t.head().steps).toHaveLength(25);
    expect(t.head().parts).toBeUndefined();
    expect(t.pageIds()).toEqual([]);
    expect(t.log).toEqual(["head"]);
  });

  it("a 25-step turn is two closed pages and a head holding steps 20 to 24", async () => {
    const t = setup();
    t.publisher.watch(KEY);
    await vi.waitFor(() => expect(t.head()).toBeDefined());
    const tag = liveTurnTag("turn-a");
    const head = t.head();
    expect(head.total).toBe(25);
    expect(head.steps.map((s) => s.text)).toEqual(steps(20, 25).map((s) => s.text));
    expect(head.parts?.turn).toBe(tag);
    expect(head.parts?.size).toBe(LIVE_PART_STEPS);
    expect(head.parts?.from).toBe(20);
    expect(head.parts?.pages.map((p) => p.k)).toEqual([0, 1]);
    expect(t.page(tag, 0)?.steps.map((s) => s.text)).toEqual(steps(0, 10).map((s) => s.text));
    expect(t.page(tag, 1)?.steps.map((s) => s.text)).toEqual(steps(10, 20).map((s) => s.text));
    expect(t.page(tag, 1)).toMatchObject({ v: 1, key: KEY, turn: tag, k: 1 });
    // The hashes name the pages' content: a reader refetches only when one changes.
    const hashes = head.parts!.pages.map((p) => p.h);
    expect(new Set(hashes).size).toBe(2);
    // Pages are written before the head that names them.
    expect(t.log.indexOf("head")).toBe(t.log.length - 1);
  });

  it("growth of the last step rewrites only the head", async () => {
    const t = setup();
    t.publisher.watch(KEY);
    await vi.waitFor(() => expect(t.head()).toBeDefined());
    t.log.length = 0;
    t.setActivity(turnOf(25, (i) => (i === 24 ? "step 24 and then some more" : `step ${i}`)));
    await t.publisher.publish();
    expect(t.log).toEqual(["head"]);
  });

  it("a change inside a closed page rewrites that page and the head, nothing else", async () => {
    const t = setup();
    t.publisher.watch(KEY);
    await vi.waitFor(() => expect(t.head()).toBeDefined());
    const before = t.head().parts!.pages.map((p) => p.h);
    t.log.length = 0;
    t.setActivity(turnOf(25, (i) => (i === 3 ? "step 3 edited" : `step ${i}`)));
    await t.publisher.publish();
    const tag = liveTurnTag("turn-a");
    expect(t.log).toEqual([`put ${liveTurnPartDoc(HANDLE, tag, 0)}`, "head"]);
    const after = t.head().parts!.pages.map((p) => p.h);
    expect(after[0]).not.toBe(before[0]);
    expect(after[1]).toBe(before[1]);
  });

  it("closing a page writes it once, then it is left alone", async () => {
    const t = setup();
    t.publisher.watch(KEY);
    await vi.waitFor(() => expect(t.head()).toBeDefined());
    t.log.length = 0;
    t.setActivity(turnOf(31));
    await t.publisher.publish();
    expect(t.log).toEqual([`put ${liveTurnPartDoc(HANDLE, liveTurnTag("turn-a"), 2)}`, "head"]);
    expect(t.head().parts?.from).toBe(30);
    expect(t.head().steps).toHaveLength(1);
  });

  it("a new turn deletes the old turn's pages after the head stops naming them", async () => {
    const t = setup();
    t.publisher.watch(KEY);
    await vi.waitFor(() => expect(t.head()).toBeDefined());
    const old = t.pageIds();
    expect(old).toHaveLength(2);
    t.log.length = 0;
    t.setTurnId("turn-b");
    t.setActivity(turnOf(12));
    await t.publisher.publish();
    const tag = liveTurnTag("turn-b");
    expect(t.pageIds()).toEqual([liveTurnPartDoc(HANDLE, tag, 0)]);
    const headAt = t.log.indexOf("head");
    for (const id of old) expect(t.log.indexOf(`del ${id}`)).toBeGreaterThan(headAt);
  });

  it("a null turn id uses tag 0", async () => {
    const t = setup();
    t.setTurnId(null);
    t.publisher.watch(KEY);
    await vi.waitFor(() => expect(t.head()).toBeDefined());
    expect(t.head().parts?.turn).toBe("0");
    expect(t.pageIds()).toEqual([liveTurnPartDoc(HANDLE, "0", 0), liveTurnPartDoc(HANDLE, "0", 1)]);
  });

  it("a page sliding out of the window is deleted", async () => {
    const t = setup();
    t.setActivity(turnOf(60));
    t.publisher.watch(KEY);
    await vi.waitFor(() => expect(t.head()).toBeDefined());
    const tag = liveTurnTag("turn-a");
    // The window holds steps 10..59: pages 1..4 closed, head is page 5.
    expect(t.head().parts?.pages.map((p) => p.k)).toEqual([1, 2, 3, 4]);
    expect(t.head().parts?.from).toBe(50);
    t.setActivity(turnOf(71));
    await t.publisher.publish();
    // Window now 21..70: page 1 is gone, page 2 is partial (21..29).
    expect(t.head().parts?.pages.map((p) => p.k)).toEqual([2, 3, 4, 5, 6]);
    expect(t.page(tag, 1)).toBeUndefined();
    expect(t.page(tag, 2)?.steps).toHaveLength(9);
  });

  it("clearing the watch deletes every page", async () => {
    const t = setup();
    t.publisher.watch(KEY);
    await vi.waitFor(() => expect(t.head()).toBeDefined());
    expect(t.pageIds()).toHaveLength(2);
    t.publisher.watch(null);
    await vi.waitFor(() => expect(t.pageIds()).toEqual([]));
    expect(t.docs.has(HANDLE)).toBe(false);
  });

  it("a phone that drops the cap gets one document again and the pages are deleted", async () => {
    const t = setup();
    t.publisher.watch(KEY);
    await vi.waitFor(() => expect(t.head()).toBeDefined());
    t.setCap(false);
    t.publisher.invalidate();
    await t.publisher.publish();
    expect(t.head().parts).toBeUndefined();
    expect(t.head().steps).toHaveLength(25);
    expect(t.pageIds()).toEqual([]);
  });

  it("a failed page write leaves the head alone this tick and retries on the next", async () => {
    const t = setup();
    t.failWhen(() => true);
    t.publisher.watch(KEY);
    await flush();
    expect(t.head()).toBeUndefined();
    expect(t.pageIds()).toEqual([]);
    t.failWhen(null);
    await t.publisher.publish();
    expect(t.head().parts?.pages).toHaveLength(2);
    expect(t.pageIds()).toHaveLength(2);
  });

  it("a failed second page does not rewrite the first page that already succeeded", async () => {
    const t = setup();
    const tag = liveTurnTag("turn-a");
    t.failWhen((doc) => doc === liveTurnPartDoc(HANDLE, tag, 1));
    t.publisher.watch(KEY);
    await flush();
    expect(t.head()).toBeUndefined();
    t.log.length = 0;
    t.failWhen(null);
    await t.publisher.publish();
    expect(t.log).toEqual([`put ${liveTurnPartDoc(HANDLE, tag, 1)}`, "head"]);
  });

  it("sweeps pages a daemon restart left behind, once per watch", async () => {
    const t = setup();
    const leftover = liveTurnPartDoc(HANDLE, "oldtag", 3);
    t.docs.set(leftover, { v: 1 });
    t.docs.set(`${liveHandle("other")}-pXX-0`, { v: 1 });
    t.publisher.watch(KEY);
    await vi.waitFor(() => expect(t.head()).toBeDefined());
    await vi.waitFor(() => expect(t.docs.has(leftover)).toBe(false));
    expect(t.docs.has(`${liveHandle("other")}-pXX-0`)).toBe(true);
    expect(t.pageIds()).toHaveLength(2);
  });

  it("writes under a quarter of the bytes over a long turn where only the tail grows", async () => {
    async function run(cap: boolean) {
      const t = setup({ cap });
      t.publisher.watch(KEY);
      await flush();
      for (let tick = 1; tick <= 60; tick++) {
        const total = 50 + Math.floor(tick / 6);
        t.setActivity(
          turnOf(total, (i) => (i === total - 1 ? `tail ${"x".repeat(tick * 40)}` : `step ${i} ${"y".repeat(3000)}`)),
        );
        await t.publisher.publish();
      }
      t.publisher.stop();
      return t.bytes;
    }
    const whole = await run(false);
    const parts = await run(true);
    expect(parts).toBeLessThan(whole * 0.25);
  });
});
