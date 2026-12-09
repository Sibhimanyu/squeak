import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { Room } from "./room.js";
import { NativeStore } from "./store.js";

/** ADR 0007 / 08.2: a Closed Duck's question shows without opening it; a Member's direct message does not open it. */

function rig() {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "closed-ask-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const room = new Room({ store });
  const s = store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title: "Asker" });
  const d = store.createDuck({ projectId: project.id, name: "Pip" });
  store.attachSessionToDuck(d.id, s.id);
  store.updateDuck(d.id, { state: "closed" });
  return { store, room, project, s, d };
}

describe("a Closed Duck that asks something", () => {
  it("needs you and shows its question in the Room, and stays Closed", () => {
    const r = rig();
    r.store.createRequest(r.s.id, "question", {
      input: { questions: [{ question: "Ship it?", options: [{ label: "Yes" }, { label: "No" }] }] },
    });
    r.store.setStatus(r.s.id, "awaiting_answer");
    const view = r.room.listDucks(r.project.id).find((x) => x.id === r.d.id)!;
    expect(view.needsYou).toBe(true);
    expect(view.open).toBe(false);
    expect(r.store.duckRow(r.d.id)!.state).toBe("closed");
    const thread = r.room.threads(r.project.id).find((t) => t.sessionId === r.s.id)!;
    expect(thread.ask?.question).toBe("Ship it?");
    expect(thread.open).toBe(false);
    expect(r.store.duckRow(r.d.id)!.state).toBe("closed");
  });
});
