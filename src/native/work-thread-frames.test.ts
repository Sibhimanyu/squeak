// One working rule on the thread: a turn starting or ending sends the Duck's thread frame (no stuck "is working"), and a
// reply in a Room thread ("Hi") opens no Task, no card and leaves the Duck idle. Composed graph, temp store, no host process.

import { afterEach, describe, expect, it } from "vitest";

import { composeForTest } from "../test-support/compose.js";
import type { HostEvent } from "./host.js";

const closers: Array<() => void> = [];
afterEach(() => {
  for (const c of closers.splice(0)) c();
});

function rig() {
  const g = composeForTest();
  closers.push(() => g.workShell.dispose());
  const project = g.store.createProject({ name: "p", rootPath: `/tmp/p-${Math.random()}`, defaultBranch: "main" });
  const chat = g.store.createSession({ cwd: project.rootPath, agent: "claude", model: "m", permissionMode: "default" });
  const duck = g.store.duckForSession(chat.id, project.id)!;
  const frames: Array<{ state?: string; id?: string }> = [];
  g.room.on("thread", (f: { thread: { state?: string; id?: string } }) => frames.push(f.thread));
  const at = () => new Date().toISOString();
  const emit = (body: Parameters<ReturnType<typeof g.store.timelineLog>["append"]>[1]) => {
    const event = g.store.timelineLog().append(chat.id, body);
    g.host.emit("event", { type: "timeline", sessionId: chat.id, event } satisfies HostEvent);
  };
  return { g, project, chat, duck, frames, emit, at };
}

describe("a thread reply", () => {
  it("sends a thread frame when its turn starts and again when it ends; no Task, no card", () => {
    const { g, project, chat, duck, frames, emit, at } = rig();
    emit({
      type: "turn.started",
      turnId: "t1",
      promptMessageId: "m1",
      text: "Hi",
      at: at(),
      origin: { kind: "thread", duckId: duck.id, postId: "p1" },
    } as never);
    expect(g.work.duck(duck.id)?.working).toBe(true);
    expect(frames.at(-1)?.state).toBe("working");
    emit({ type: "reply.done", turnId: "t1", messageId: "r1", text: "Hello!", at: at() } as never);
    emit({ type: "turn.ended", turnId: "t1", outcome: "done", at: at() } as never);
    expect(g.work.duck(duck.id)?.working).toBe(false);
    expect(frames.at(-1)?.state).toBe("idle");
    expect(g.store.roomTaskRows(project.id)).toEqual([]);
    expect(g.work.ducksOf(project.id).find((d) => d.sessionId === chat.id)?.working).toBe(false);
  });

  it("a turn that ended while a Duckling runs stays working in the thread until the last one ends", () => {
    const { g, duck, chat, frames, emit, at } = rig();
    emit({ type: "turn.started", turnId: "t1", promptMessageId: "m1", text: "go", at: at() } as never);
    emit({ type: "turn.ended", turnId: "t1", outcome: "done", at: at() } as never);
    g.host.emit("event", {
      type: "status",
      sessionId: chat.id,
      status: "idle",
      ducklings: {
        running: 1,
        items: [{ id: "d1", kind: "agent", title: "Scout", status: "running", startedAt: at() }],
      },
    } satisfies HostEvent);
    expect(frames.at(-1)?.state).toBe("working");
    g.host.emit("event", {
      type: "status",
      sessionId: chat.id,
      status: "idle",
      ducklings: {
        running: 0,
        items: [{ id: "d1", kind: "agent", title: "Scout", status: "done", startedAt: at() }],
      },
    } satisfies HostEvent);
    expect(g.work.duck(duck.id)?.working).toBe(false);
    expect(frames.at(-1)?.state).toBe("idle");
  });
});
