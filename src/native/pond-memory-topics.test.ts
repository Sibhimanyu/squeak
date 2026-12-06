import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { MemorySeen } from "./memory-seen.js";
import { NotebookError, PondNotebook } from "./pond-notebook.js";
import { NativeStore } from "./store.js";

/** The topic and isNew a Memory entry carries (Memory redesign): filed on write, moved by the Owner, new since last seen. */

function rig() {
  const store = new NativeStore(":memory:");
  const project = store.createProject({ name: "app", rootPath: "/app", defaultBranch: "main", kind: "folder" });
  let t = 1000;
  const now = () => ++t;
  const notebook = new PondNotebook(store, now);
  return { store, pid: project.id, notebook, now };
}

const owner = { role: "owner" } as const;

describe("Memory topics", () => {
  it("files a Duck's and the Owner's entry when written, and answers the topics in order with their labels", () => {
    const r = rig();
    r.notebook.add(r.pid, "Never commit from a sparse clone of the Pages repo.", "Kiwi");
    r.notebook.addEntry(r.pid, "Prefers short neutral words in the UI.", owner);
    const view = r.notebook.memory(r.pid);
    expect(view.entries.map((e) => e.topic)).toEqual(["watch", "preferences"]);
    expect(view.topics).toEqual([
      { id: "run", label: "How to run it" },
      { id: "preferences", label: "Your preferences" },
      { id: "watch", label: "Watch out for" },
      { id: "people", label: "People and access" },
      { id: "other", label: "Other" },
    ]);
  });

  it("gives an entry nobody filed (an older one) a topic at read time", () => {
    const r = rig();
    // Written straight into the store, as every entry was before topics existed.
    r.store.addNotebookEntry(r.pid, "npm run dev starts the web app.", { kind: "duck", name: "Pip" }, 5);
    r.store.addNotebookEntry(r.pid, "The office is in Chennai.", { kind: "duck", name: "Pip" }, 6);
    expect(r.notebook.memory(r.pid).entries.map((e) => e.topic)).toEqual(["run", "other"]);
  });

  it("lets the Owner add under a topic and move an entry without changing its text or author", () => {
    const r = rig();
    r.notebook.add(r.pid, "The office is in Chennai.", "Pip", "Zoom setup");
    const added = r.notebook.addEntry(r.pid, "Staging is on port 9000.", owner, "people");
    expect(added.topic).toBe("people");
    const [duck] = r.notebook.memory(r.pid).entries;
    const moved = r.notebook.editEntry(r.pid, duck!.id, undefined, owner, "watch");
    expect(moved).toMatchObject({
      text: "The office is in Chennai.",
      topic: "watch",
      by: { kind: "duck", name: "Pip" },
    });
    expect(r.notebook.memory(r.pid).entries[0]!.topic).toBe("watch");
  });

  it("keeps the chosen topic when the text is edited, and refuses an unknown topic", () => {
    const r = rig();
    r.notebook.add(r.pid, "The office is in Chennai.", "Pip");
    const [e] = r.notebook.memory(r.pid).entries;
    r.notebook.editEntry(r.pid, e!.id, undefined, owner, "people");
    const edited = r.notebook.editEntry(r.pid, e!.id, "The office is in Madurai.", owner);
    expect(edited.topic).toBe("people");
    expect(() => r.notebook.editEntry(r.pid, e!.id, undefined, owner, "bogus")).toThrow(NotebookError);
  });

  it("refuses a Member moving an entry", () => {
    const r = rig();
    r.notebook.add(r.pid, "Mind the cache.", "Pip");
    const [e] = r.notebook.memory(r.pid).entries;
    expect(() => r.notebook.editEntry(r.pid, e!.id, undefined, { role: "member" }, "run")).toThrow(/Owner/);
  });
});

describe("Memory isNew", () => {
  it("marks Duck entries newer than the seen marker, never the Owner's own, and is absent when not tracked", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memory-isnew-"));
    const r = rig();
    let clock = 5000;
    const seen = new MemorySeen(dir, r.store, () => clock);
    r.notebook.add(r.pid, "Old duck lesson, always kept.", "Pip");
    expect(r.notebook.memory(r.pid, seen.seenAt(r.pid)).entries[0]!.isNew).toBe(true);
    seen.markSeen(r.pid);
    clock = 9000;
    r.store.addNotebookEntry(r.pid, "Fresh duck lesson.", { kind: "duck", name: "Kiwi" }, 9500);
    r.notebook.addEntry(r.pid, "Mine.", owner);
    const view = r.notebook.memory(r.pid, seen.seenAt(r.pid));
    expect(view.entries.map((e) => [e.text, e.isNew])).toEqual([
      ["Old duck lesson, always kept.", false],
      ["Fresh duck lesson.", true],
      ["Mine.", false],
    ]);
    expect(r.notebook.memory(r.pid).entries[0]).not.toHaveProperty("isNew");
  });
});
