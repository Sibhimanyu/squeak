import { afterEach, describe, expect, it, vi } from "vitest";

import type { Activity } from "../fleet/activity.js";
import type { QueueItem } from "../fleet/reply-types.js";
import {
  condenseHistory,
  LIVE_QUEUE_TEXT_CHARS,
  LIVE_STEPS,
  liveHandle,
  LiveTurnPublisher,
  LIVE_PART_STEPS,
  liveTurnPartDoc,
  liveTurnTag,
  type LiveTurn,
  type LiveTurnPart,
} from "./live-turn.js";

afterEach(() => {
  vi.useRealTimers();
});

function setup() {
  let activity: Activity | null = { total: 1, steps: [{ kind: "thinking", text: "Reading the splitter.", at: "t1" }] };
  const docs = new Map<string, LiveTurn>();
  const write = vi.fn(async (handle: string, turn: LiveTurn) => {
    docs.set(handle, turn);
  });
  const clear = vi.fn(async (handle: string) => {
    docs.delete(handle);
  });
  const publisher = new LiveTurnPublisher({
    read: (key) => (key === "gone" ? null : { activity, working: true }),
    write,
    clear,
  });
  return {
    publisher,
    docs,
    write,
    clear,
    setActivity: (next: Activity | null) => (activity = next),
  };
}

describe("condenseHistory", () => {
  const m = (role: "user" | "assistant", text: string, i: number) => ({
    id: `m${i}`,
    role,
    text,
    at: null,
    turnId: null,
  });

  it("keeps every message, including the agent's notes between steps", () => {
    const history = condenseHistory([
      m("user", "Fix the splitter", 0),
      m("assistant", "Looking at it", 1),
      m("assistant", "Fixed: the splitter keeps tags balanced.", 2),
      m("user", "Add tests", 3),
      m("assistant", "Added three.", 4),
    ]);
    expect(history.map((h) => [h.role, h.text])).toEqual([
      ["user", "Fix the splitter"],
      ["assistant", "Looking at it"],
      ["assistant", "Fixed: the splitter keeps tags balanced."],
      ["user", "Add tests"],
      ["assistant", "Added three."],
    ]);
  });

  it("keeps the work behind each agent message, and carries the work before a user message", () => {
    const withWork = (role: "user" | "assistant", text: string, i: number, workBefore?: number) => ({
      ...m(role, text, i),
      ...(workBefore ? { workBefore } : {}),
    });
    const history = condenseHistory([
      withWork("user", "Fix it", 0),
      withWork("assistant", "Looking", 1, 2),
      withWork("assistant", "Fixed.", 2, 3),
      withWork("user", "Again", 3, 4),
      withWork("assistant", "Done.", 4),
    ]);
    expect(history.map((h) => [h.role, h.workBefore])).toEqual([
      ["user", undefined],
      ["assistant", 2],
      ["assistant", 3],
      ["user", 4],
      ["assistant", undefined],
    ]);
  });
});

describe("LiveTurnPublisher", () => {
  it("writes the watched session's turn at once, then only when it changes", async () => {
    vi.useFakeTimers();
    const t = setup();
    t.publisher.watch("s1");
    await vi.advanceTimersByTimeAsync(0);
    expect(t.docs.get(liveHandle("s1"))).toMatchObject({ v: 1, key: "s1", working: true, total: 1 });

    await vi.advanceTimersByTimeAsync(3_000);
    expect(t.write).toHaveBeenCalledTimes(1);

    t.setActivity({
      total: 2,
      steps: [
        { kind: "thinking", text: "Reading the splitter.", at: "t1" },
        { kind: "tool", text: "Run npm test", at: "t2" },
      ],
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.write).toHaveBeenCalledTimes(2);
    expect(t.docs.get(liveHandle("s1"))!.steps).toHaveLength(2);
    t.publisher.stop();
  });

  it("deletes the document when nobody is watching, so thinking does not linger", async () => {
    vi.useFakeTimers();
    const t = setup();
    t.publisher.watch("s1");
    await vi.advanceTimersByTimeAsync(0);
    t.publisher.watch(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.docs.size).toBe(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(t.write).toHaveBeenCalledTimes(1);
  });

  it("a write that loses the race with a new watch is cleaned up", async () => {
    vi.useFakeTimers();
    const t = setup();
    let release!: () => void;
    t.write.mockImplementationOnce(async (handle, turn) => {
      await new Promise<void>((resolve) => (release = resolve));
      t.docs.set(handle, turn);
    });
    t.publisher.watch("s1");
    await vi.advanceTimersByTimeAsync(0);
    t.publisher.watch(null);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.docs.size).toBe(0);
  });

  describe("the chat's queue", () => {
    function withQueue(read: (key: string) => Promise<QueueItem[] | null>) {
      const docs = new Map<string, LiveTurn>();
      const write = vi.fn(async (handle: string, turn: LiveTurn) => {
        docs.set(handle, turn);
      });
      const activity: Activity = { total: 1, steps: [{ kind: "you", text: "use the fake clock", at: "t1" }] };
      const publisher = new LiveTurnPublisher({
        read: () => ({ activity, working: true }),
        write,
        clear: async () => undefined,
        queue: read,
      });
      return { publisher, docs, write };
    }

    it("is published with the turn, each text capped, and a change in it alone writes", async () => {
      vi.useFakeTimers();
      let queue: QueueItem[] = [{ id: "q1", text: "z".repeat(3_000), mode: "queue", position: 0 }];
      const t = withQueue(async () => queue);
      t.publisher.watch("s1");
      await vi.advanceTimersByTimeAsync(0);
      const turn = t.docs.get(liveHandle("s1"))!;
      expect(turn.steps).toEqual([{ kind: "you", text: "use the fake clock", at: "t1" }]);
      expect(turn.queue).toHaveLength(1);
      expect(turn.queue![0]!.text.length).toBe(LIVE_QUEUE_TEXT_CHARS);

      await vi.advanceTimersByTimeAsync(1_000);
      expect(t.write).toHaveBeenCalledTimes(1);
      queue = [];
      await vi.advanceTimersByTimeAsync(1_000);
      expect(t.write).toHaveBeenCalledTimes(2);
      expect(t.docs.get(liveHandle("s1"))!.queue).toEqual([]);
      t.publisher.stop();
    });
  });
});

describe("LiveTurnPublisher.nudge", () => {
  it("publishes at once, and coalesces nudges during a publish into exactly one more run", async () => {
    let release: (() => void) | null = null;
    let reads = 0;
    const publisher = new LiveTurnPublisher({
      read: () => ({ activity: null, working: true }),
      write: async () => undefined,
      clear: async () => undefined,
      queue: async () => {
        reads += 1;
        if (reads === 1) {
          await new Promise<void>((resolve) => (release = resolve));
        }
        return [{ id: `i${reads}`, text: "x", mode: "queue", position: 0 }];
      },
    });
    publisher.watch("k"); // starts the first publish, which blocks in the queue read
    await Promise.resolve();
    publisher.nudge();
    publisher.nudge();
    publisher.nudge();
    expect(reads).toBe(1);
    release!();
    await vi.waitFor(() => expect(reads).toBe(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(reads).toBe(2);
    publisher.stop();
  });
});

describe("a long turn in pages", () => {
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
  });
});
