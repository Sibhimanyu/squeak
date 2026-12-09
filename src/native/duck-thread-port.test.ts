import { EventEmitter } from "node:events";

import { describe, expect, it, vi } from "vitest";

import { DT_ASK_PREFIX, mergeAsks } from "../mirror/duck-thread-mirror.js";
import type { AsksPort } from "../mirror/ask-card.js";
import { duckThreadPort } from "./duck-thread-port.js";
import type { TimelineEvent } from "./timeline.js";

const at = "2026-12-09T10:00:00.000Z";

function rig(requests: unknown[] = []) {
  const events: TimelineEvent[] = [];
  const host = Object.assign(new EventEmitter(), {
    timelinePage: () => ({ events, lastSeq: events.length }),
    send: vi.fn(async () => ({ queued: false })),
    respond: vi.fn(() => null),
  });
  const duck = { id: "d1", projectId: "p1", colourSeed: "seed", currentSessionId: "s1" };
  const store = {
    getProject: () => ({ id: "p1" }),
    getSession: () => ({ id: "s1" }),
    duckBySession: (id: string) => (id === "s1" ? duck : null),
    duckRow: (id: string) => (id === "d1" ? duck : null),
    roomPostById: () => null,
    roomPostsTo: () => [],
    recentRequests: () => requests,
    idempotencyGet: () => undefined,
  };
  const room = { threadOf: () => ({ name: "Pip", chatStatus: "idle" }), ownerName: () => "Sib", senderName: () => "x" };
  const port = duckThreadPort({ store, room, host } as never);
  return { port, host, events };
}

describe("the Duck-thread port", () => {
  it("reads the same items the panel draws, and tells the thread's Pond", () => {
    const t = rig();
    t.events.push({
      seq: 1,
      type: "turn.started",
      turnId: "t1",
      promptMessageId: "m1",
      text: "hi",
      at,
    } as TimelineEvent);
    expect(t.port.pondOf("s1")).toBe("p1");
    const snap = t.port.read("s1")!;
    expect(snap.duckId).toBe("d1");
    expect(snap.items.map((i) => i.id)).toEqual(["p-t1"]);
  });

  it("wakes the watcher on a thread turn and an ended turn, not on a tool step or a non-thread turn", () => {
    const t = rig();
    const seen = vi.fn();
    const stop = t.port.watch(seen);
    const ev = (event: object) => t.host.emit("event", { type: "timeline", sessionId: "s1", event });
    ev({ type: "turn.started", origin: { kind: "outside" } });
    ev({ type: "step.added", kind: "tool" });
    expect(seen).not.toHaveBeenCalled();
    ev({ type: "turn.started", origin: { kind: "thread", duckId: "d1" } });
    ev({ type: "turn.ended" });
    expect(seen).toHaveBeenCalledTimes(2);
    stop();
    ev({ type: "turn.ended" });
    expect(seen).toHaveBeenCalledTimes(2);
  });

  it("sends a person's words as a thread turn, naming a Member", async () => {
    const t = rig();
    await t.port.send("s1", "hello", { clientNonce: "cliq:1", author: { id: "m1", name: "Asha" } });
    expect(t.host.send).toHaveBeenCalledWith(
      "s1",
      "hello",
      expect.objectContaining({
        origin: { kind: "thread", duckId: "d1" },
        mode: "steer",
        clientNonce: "cliq:1",
        author: expect.objectContaining({ name: "Asha" }),
      }),
    );
  });

  it("answers a thread ask card through the host, and refuses a stale one", async () => {
    const open = {
      id: "r1",
      kind: "tool",
      payload: { toolName: "Bash", input: { command: "ls" } },
      createdAt: at,
      resolvedAt: null,
    };
    const t = rig([open]);
    const asks = t.port.asks!;
    const id = `${DT_ASK_PREFIX}d1`;
    expect(asks.live(id)).toMatchObject({ requestId: "r1", kind: "approval", pondId: "p1" });
    expect(asks.pondOf(id)).toBe("p1");
    const who = {
      kind: "owner",
      accountId: "owner",
      memberId: "owner",
      name: "Sib",
      canMakeTask: true,
      canStart: true,
    } as const;
    expect(await asks.decide(id, "r1", { kind: "allow" }, who)).toEqual({ ok: true });
    expect(t.host.respond).toHaveBeenCalledWith("r1", { decision: "allow" });
    expect(await asks.decide(id, "other", { kind: "deny" }, who)).toMatchObject({ ok: false });
  });
});

describe("mergeAsks", () => {
  const stub = (tag: string): AsksPort => ({
    live: () => null,
    resolved: () => null,
    pondOf: () => tag,
    titleOf: () => tag,
    decide: async () => ({ ok: true }),
  });

  it("sends a dt_ Task id to the Duck-thread asks and any other to the Tasks'", () => {
    const merged = mergeAsks(stub("tasks"), stub("thread"))!;
    expect(merged.pondOf(`${DT_ASK_PREFIX}d1`)).toBe("thread");
    expect(merged.pondOf("task-9")).toBe("tasks");
  });

  it("is the Tasks' asks alone when there is no Duck-thread feed", () => {
    const tasks = stub("tasks");
    expect(mergeAsks(tasks, undefined)).toBe(tasks);
  });
});
