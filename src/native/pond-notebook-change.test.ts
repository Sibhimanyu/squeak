import { describe, expect, it } from "vitest";

import { PondNotebook } from "./pond-notebook.js";
import { NativeStore } from "./store.js";

/** `onChange` (10.1c): the hook the Flotilla uses to republish the Memory; it fires for a real change and nothing else. */
function rig() {
  const store = new NativeStore(":memory:");
  const project = store.createProject({ name: "app", rootPath: "/app", defaultBranch: "main", kind: "folder" });
  let t = 1000;
  const notebook = new PondNotebook(store, () => ++t);
  const seen: string[] = [];
  const off = notebook.onChange((projectId) => seen.push(projectId));
  return { pid: project.id, notebook, seen, off };
}

describe("PondNotebook.onChange", () => {
  it("fires for a Duck's remember, an Owner add, edit and delete, and the whole-text save", () => {
    const r = rig();
    r.notebook.add(r.pid, "Mind the cache.", "Upma", "Setup");
    expect(r.seen).toHaveLength(1);
    const added = r.notebook.addEntry(r.pid, "Use pnpm.", { role: "owner" });
    expect(r.seen).toHaveLength(2);
    r.notebook.editEntry(r.pid, added.id, "Use pnpm 9.", { role: "owner" });
    expect(r.seen).toHaveLength(3);
    r.notebook.deleteEntry(r.pid, added.id, { role: "owner" });
    expect(r.seen).toHaveLength(4);
    r.notebook.replace(r.pid, ["Mind the cache.", "Another."]);
    expect(r.seen).toEqual(Array(5).fill(r.pid));
  });

  it("does not fire for a repeat lesson, an unchanged edit, a refused write or a briefing", () => {
    const r = rig();
    r.notebook.add(r.pid, "Mind the cache.", "Upma");
    const entry = r.notebook.addEntry(r.pid, "Use pnpm.", { role: "owner" });
    const before = r.seen.length;
    r.notebook.add(r.pid, "Mind the cache.", "Upma");
    r.notebook.editEntry(r.pid, entry.id, "Use pnpm.", { role: "owner" });
    expect(() => r.notebook.addEntry(r.pid, "Nope.", { role: "member" })).toThrow();
    expect(() => r.notebook.addEntry(r.pid, "Use pnpm.", { role: "owner" })).toThrow();
    r.notebook.forBriefing(r.pid);
    expect(r.seen).toHaveLength(before);
  });

  it("stops after the returned off, and a listener that throws never breaks the write", () => {
    const r = rig();
    r.notebook.onChange(() => {
      throw new Error("boom");
    });
    r.notebook.add(r.pid, "One.", "Upma");
    expect(r.seen).toHaveLength(1);
    r.off();
    r.notebook.add(r.pid, "Two.", "Upma");
    expect(r.seen).toHaveLength(1);
  });
});
