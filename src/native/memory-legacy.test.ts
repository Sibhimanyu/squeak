import { describe, expect, it } from "vitest";

import { PondNotebook } from "./pond-notebook.js";
import { parseLegacyMemory } from "./memory-legacy.js";
import { NativeStore } from "./store.js";
import { rawDbForTests } from "./store-test-support.js";

/** Carried-over log lines are served as clean entries; a Duck's author is resolved; use counts are real. */

describe("parseLegacyMemory", () => {
  it.each([
    [
      "2026-11-24 can we make the styling more modern macos? -> Applied a macOS-style pass. [sibhimanyu/heresay]",
      { text: "Applied a macOS-style pass.", branch: "sibhimanyu/heresay" },
    ],
    ["2026-11-24 hi -> Hi! [a/b]", { text: "Hi!", branch: "a/b" }],
    ["2026-11-24 Hi (failed) [sibhimanyu/x]", { text: "Hi (failed)", branch: "sibhimanyu/x" }],
    [
      "2026-10-26 A -> Heresay 0.2.40 is live. [crash-reports]",
      { text: "Heresay 0.2.40 is live.", branch: "crash-reports" },
    ],
    ["2026-11-24 no branch -> The reply", { text: "The reply" }],
    ["2026-11-24 why -> a -> b chain [x]", { text: "a -> b chain", branch: "x" }],
  ])("%s", (raw, want) => {
    expect(parseLegacyMemory(raw)).toMatchObject(want);
  });

  it("reads the day as noon UTC", () => {
    expect(parseLegacyMemory("2026-11-24 q -> a")!.at).toBe(Date.UTC(2026, 10, 24, 12));
  });

  it.each(["Always run the full suite before pushing.", "I prefer tabs.", "2026-11-24 "])("leaves %j alone", (raw) => {
    expect(parseLegacyMemory(raw)).toBeNull();
  });
});

describe("Memory view", () => {
  function rig() {
    const store = new NativeStore(":memory:");
    const project = store.createProject({ name: "app", rootPath: "/app", defaultBranch: "main", kind: "folder" });
    let t = 5_000_000_000_000;
    const notebook = new PondNotebook(store, () => ++t);
    return { store, pid: project.id, notebook };
  }

  it("serves a log line as its reply, branch and own day, in the author's name", () => {
    const r = rig();
    const duck = r.store.createDuck({ projectId: r.pid, name: "Upma" });
    r.notebook.add(r.pid, "2026-11-24 styling? -> Applied a macOS pass. [sib/heresay]", "Upma");
    const [e] = r.notebook.memory(r.pid).entries;
    expect(e).toMatchObject({
      text: "Applied a macOS pass.",
      branch: "sib/heresay",
      createdAt: Date.UTC(2026, 10, 24, 12),
      by: { kind: "duck", name: "Upma", duckId: duck.id },
      useCount: 0,
    });
  });

  it("leaves a lesson and a person's words as written, without a branch", () => {
    const r = rig();
    r.notebook.add(r.pid, "Always run the full suite.", "Upma");
    r.notebook.addEntry(r.pid, "2026-11-24 my own note", { role: "owner" });
    const [lesson, mine] = r.notebook.memory(r.pid).entries;
    expect(lesson).toMatchObject({ text: "Always run the full suite." });
    expect(lesson).not.toHaveProperty("branch");
    expect(mine).toMatchObject({ text: "2026-11-24 my own note", by: { kind: "person" } });
  });

  it("counts each time a briefing gives an entry out", () => {
    const r = rig();
    r.notebook.add(r.pid, "Mind the cache.", "Upma");
    expect(r.notebook.memory(r.pid).entries[0]!.useCount).toBe(0);
    r.notebook.forBriefing(r.pid);
    r.notebook.forBriefing(r.pid);
    expect(r.notebook.memory(r.pid).entries[0]!.useCount).toBe(2);
  });

  it("an entry moved from a Duck's own notebook keeps that Duck as its author", () => {
    const r = rig();
    const duck = r.store.createDuck({ projectId: r.pid, name: "Fig" });
    rawDbForTests(r.store).prepare("UPDATE ducks SET notebook=? WHERE id=?").run("- Prefer small commits.", duck.id);
    // The migration runs when a store opens: reopen over the same rows.
    (r.store as unknown as { migrateDuckNotebooks(): void }).migrateDuckNotebooks();
    const [e] = r.notebook.memory(r.pid).entries;
    expect(e).toMatchObject({ text: "Prefer small commits.", by: { kind: "duck", name: "Fig", duckId: duck.id } });
  });
});
