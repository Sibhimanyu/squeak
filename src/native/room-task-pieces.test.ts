import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { Room } from "./room.js";
import {
  ago,
  asksForTask,
  looksImperative,
  RoomTasks,
  stripMention,
  stripTaskPhrase,
  TASK_UNBOUND_MS,
  taskTitle,
  tokens,
  wordCount,
} from "./room-tasks.js";
import { NativeStore } from "./store.js";
import type { SessionRow } from "./types.js";

// Characterisation for the pieces split out of room-tasks.ts (05.5): the pure text helpers, the Task action
// validation, the briefing and the "handed turn never showed up" settle. They pass before and after the move.

function rig(clock: { t: number } = { t: Date.now() }) {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pieces-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const chat = (title: string): SessionRow =>
    store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title });
  const room = new Room({ store, ownerName: () => "Sam" });
  const sent: Array<{ id: string; text: string }> = [];
  const tasks = new RoomTasks({
    store,
    room,
    send: async (id, text) => void sent.push({ id, text }),
    newThread: async (_p, _text, title) => chat(title),
    settings: () => ({ askBeforeStarting: true, maxWorkingDucks: 4 }),
    call: async () => '{"task":false,"title":"","text":"","carries":[]}',
    now: () => clock.t,
  });
  return { store, room, tasks, chat, sent, clock, pid: project.id, say: (t: string) => room.personPost(project.id, t) };
}

describe("text helpers", () => {
  it("strips the @mention, counts words and spots an imperative", () => {
    expect(stripMention("@Pip Squeak, fix the bar", "Pip Squeak")).toBe("fix the bar");
    expect(stripMention("hey @Pip fix it", "Pip")).toBe("hey fix it");
    expect(wordCount("  one two\nthree ")).toBe(3);
    expect(looksImperative("Fix the bar")).toBe(true);
    expect(looksImperative("the bar is off")).toBe(false);
  });

  it("words the age, tokenises and titles", () => {
    expect(ago(10_000)).toBe("just now");
    expect(ago(5 * 60_000)).toBe("5 min ago");
    expect(ago(3 * 3_600_000)).toBe("3 h ago");
    expect(ago(20 * 3_600_000)).toBe("today");
    expect(ago(48 * 3_600_000)).toBe("2 days ago");
    expect([...tokens("Fixing the layouts of Builders")]).toEqual(expect.arrayContaining(["layout"]));
    expect(taskTitle("Fix the bar. Then more.")).toBe("Fix the bar. Then more");
    expect(taskTitle("   ")).toBe("New task");
    expect(taskTitle("x".repeat(100)).length).toBeLessThanOrEqual(60);
    expect(asksForTask("make it a task")).toBe(true);
    expect(stripTaskPhrase("make it a task")).toBe("");
  });
});

describe("Task actions refuse a bad body", () => {
  it("names the first unknown key, a misplaced field and an unknown action", async () => {
    const r = rig();
    const t = r.tasks.fromMessage(r.pid, r.say("fix the layout builder spacing").id);
    const bad = (body: Record<string, unknown>) => r.tasks.act(r.pid, t.id, body);
    await expect(bad({ action: "go", nope: 1 })).rejects.toThrow(/unknown key: nope/);
    await expect(bad({ action: "wat" })).rejects.toThrow(/action must be/);
    await expect(bad({ action: "drop", messageIds: [] })).rejects.toThrow(/messageIds is only for/);
    await expect(bad({ action: "drop", role: "x" })).rejects.toThrow(/role is only for/);
    await expect(bad({ action: "go", sessionId: "a", duckId: "b" })).rejects.toThrow(/not both/);
    await expect(bad({ action: "drop", place: { kind: "new", branch: "b" } })).rejects.toThrow(/place is only for/);
    await expect(bad({ action: "go", place: { kind: "x" } })).rejects.toThrow(/place.kind must be/);
    await expect(bad({ action: "go", messageIds: ["nope"] })).rejects.toThrow(/isn't part of this task/);
    await expect(r.tasks.act(r.pid, "task:missing", { action: "drop" })).rejects.toThrow(/No such job/);
    await expect(bad({ action: "continue" })).rejects.toThrow(/not stopped/);
    await expect(bad({ action: "approve" })).rejects.toThrow(/not waiting for approval/);
    await expect(bad({ action: "deny" })).rejects.toThrow(/No Duck is asking/);
  });
});

describe("the briefing and the discussion", () => {
  it("promptOf appends the kept discussion, never the Task's own message; briefingOf adds how to work", () => {
    const r = rig();
    r.say("the spacing is off");
    const t = r.tasks.fromMessage(r.pid, r.say("fix the layout builder spacing").id);
    expect(t.discussion.map((m) => m.text)).toEqual(["the spacing is off", "fix the layout builder spacing"]);
    expect(r.tasks.promptOf(t)).toBe(
      "fix the layout builder spacing\n\nRoom discussion before this, oldest first:\nSam: the spacing is off",
    );
    const duck = r.store.createDuck({ projectId: r.pid, name: "Pip" });
    const brief = r.tasks.briefingOf(r.pid, t, duck);
    expect(brief.startsWith(r.tasks.promptOf(t))).toBe(true);
    expect(brief).toContain("How to work this task:");
  });

  it("discussionFor starts after the previous Task and ends at the post", () => {
    const r = rig();
    const first = r.tasks.fromMessage(r.pid, r.say("fix the first thing in the app").id);
    r.say("a thought between");
    const post = r.say("fix the second thing in the app");
    const texts = r.tasks.discussionFor(r.pid, post).map((m) => m.text);
    expect(texts).toEqual(["a thought between", "fix the second thing in the app"]);
    expect(first.id).toBeTruthy();
  });
});

describe("a handed turn that never shows up", () => {
  it("is blocked once the chat has been idle for TASK_UNBOUND_MS, and not before", async () => {
    const r = rig();
    const s = r.chat("Layout builder");
    const t = r.tasks.fromMessage(r.pid, r.say("fix the layout builder spacing").id);
    await r.tasks.act(r.pid, t.id, { action: "go", sessionId: s.id });
    expect(r.tasks.get(t.id)!.task.state).toBe("working");
    r.clock.t += TASK_UNBOUND_MS - 1_000;
    r.tasks.workShell.apply({ t: "tick", at: r.clock.t });
    expect(r.tasks.list(r.pid)[0]!.state).toBe("working");
    r.clock.t += 2_000;
    r.tasks.workShell.apply({ t: "tick", at: r.clock.t });
    expect(r.tasks.list(r.pid)[0]!.state).toBe("blocked");
    expect(r.tasks.get(t.id)!.task.state).toBe("blocked");
  });
});
