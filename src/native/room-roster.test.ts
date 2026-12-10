import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { Room, type DuckHelpers } from "./room.js";
import { NativeStore } from "./store.js";
import type { SessionRow } from "./types.js";

/**
 * One Pond roster: the host's Duck list is the only list of a Pond's Ducks. The owner's greenroom contradictions
 * (2026-11-25) are each one case here: a Duck whose Ducklings still work is Working everywhere, a nameless old closed
 * import is listed Closed and counted, and a Duck on Main with a Stream names that Stream, never a folder branch.
 */
function rig() {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "roster-"));
  const project = store.createProject({ name: "greenroom", rootPath: dir, defaultBranch: "main", kind: "git" });
  const helpers = new Map<string, DuckHelpers>();
  const room = new Room({ store, helpers: (id) => helpers.get(id) ?? null });
  const chat = (title: string | undefined): SessionRow =>
    store.createSession({
      cwd: dir,
      agent: "claude",
      model: "m",
      permissionMode: "default",
      ...(title ? { title } : {}),
    });
  const duck = (name: string | null, title: string, opts: { off?: boolean } = {}) => {
    const s = chat(title);
    const d = store.createDuck({ projectId: project.id, name });
    store.attachSessionToDuck(d.id, s.id);
    if (opts.off) store.updateDuck(d.id, { state: "closed" });
    return { s, d: store.duckRow(d.id)! };
  };
  return { store, project, room, helpers, duck, dir };
}

describe("the Pond roster", () => {
  it("counts a failed Duck under Needs you whether it is open or closed (the owner's greenroom Zoom chat), says why, and lets go once dismissed", () => {
    const r = rig();
    r.duck("Pickle", "Fix Bugs Using Ducklings");
    const zoom = r.duck(null, "Zoom SDK Video Subscription Instability", { off: true });
    r.store.setStatus(zoom.s.id, "error", true);
    r.store.appendMessage(zoom.s.id, "system", "system/error", {
      text: "Squeak couldn't load this chat's earlier conversation.",
    });
    const before = r.room
      .listDucks(r.project.id)
      .find((d) => d.chatTitle === "Zoom SDK Video Subscription Instability")!;
    expect(before).toMatchObject({ needsYou: true, needsYouReason: "failed", activity: "error", open: false });
    expect(before.failure).toBe("Squeak couldn't load this chat's earlier conversation.");
    expect(r.room.duckCounts(r.project.id)).toMatchObject({ open: 1, needsYou: 1, closed: 1 });

    expect(r.store.acknowledgeError(zoom.s.id)).toBe(true);
    const after = r.room
      .listDucks(r.project.id)
      .find((d) => d.chatTitle === "Zoom SDK Video Subscription Instability")!;
    expect(after.needsYou).toBe(false);
    expect(after.activity).toBe("idle");
    expect(after.failure).toBeUndefined();
    expect(r.room.duckCounts(r.project.id).needsYou).toBe(0);
  });
});
