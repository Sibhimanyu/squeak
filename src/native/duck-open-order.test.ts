/* eslint-disable @typescript-eslint/no-explicit-any -- host events are hand-built in tests */
import { EventEmitter } from "node:events";

import { describe, expect, it } from "vitest";

import { attachSqueakPosts, Room } from "./room.js";
import { NativeStore } from "./store.js";
import { rawDbForTests } from "./store-test-support.js";

const later = () => new Promise((r) => setTimeout(r, 5));

function rig() {
  const store = new NativeStore(":memory:");
  const project = store.createProject({
    name: "app",
    rootPath: "/tmp/duck-open-order",
    defaultBranch: "main",
    kind: "folder",
  });
  const room = new Room({ store, ownerName: () => "Sam", members: () => 1, deliver: async () => {} });
  const host = new EventEmitter();
  attachSqueakPosts(host as any, store, room);
  const duck = (name: string, state: "open" | "closed" = "open") => {
    const s = store.createSession({
      cwd: "/tmp/duck-open-order",
      agent: "claude",
      model: "m",
      permissionMode: "default",
      title: name,
    });
    const d = store.createDuck({ projectId: project.id, name, state });
    store.attachSessionToDuck(d.id, s.id);
    return { d, s };
  };
  return { store, project, room, host, duck };
}

describe("a Duck's openedAt (the Pond tab strip's order)", () => {
  it("is its creation, moves only on a Closed-to-Open change, and never on activity", async () => {
    const { store, room, project, duck } = rig();
    const a = duck("Ada");
    const b = duck("Bo");
    const first = room.listDucks(project.id);
    const openedA = first.find((d) => d.id === a.d.id)!.openedAt;
    expect(openedA).toBe(Date.parse(store.duckRow(a.d.id)!.createdAt));

    await later();
    store.setStatus(a.s.id, "working"); // activity bumps lastActiveAt
    const after = room.listDucks(project.id);
    expect(after.find((d) => d.id === a.d.id)!.openedAt).toBe(openedA);
    expect(after.find((d) => d.id === a.d.id)!.lastActiveAt).toBeGreaterThanOrEqual(
      first.find((d) => d.id === a.d.id)!.lastActiveAt,
    );

    room.setOpenById(a.d.id, false);
    expect(room.listDucks(project.id).find((d) => d.id === a.d.id)!.openedAt).toBe(openedA);
    await later();
    room.setOpenById(a.d.id, true);
    const reopened = room.listDucks(project.id);
    expect(reopened.find((d) => d.id === a.d.id)!.openedAt).toBeGreaterThan(
      reopened.find((d) => d.id === b.d.id)!.openedAt,
    );
  });

  it("a row from before the column reads as its creation", () => {
    const { store, room, project, duck } = rig();
    const a = duck("Ada");
    rawDbForTests(store).prepare("UPDATE ducks SET opened_at=NULL WHERE id=?").run(a.d.id);
    expect(room.listDucks(project.id)[0]!.openedAt).toBe(Date.parse(store.duckRow(a.d.id)!.createdAt));
  });
});

describe("a Closed Duck wakes by itself", () => {
  it("opens when a question or approval waits for the person; an Open Duck is untouched", () => {
    const { store, host, duck } = rig();
    const closed = duck("Ada", "closed");
    const open = duck("Bo");
    host.emit("event", { type: "request", sessionId: open.s.id, request: {} });
    expect(store.duckRow(open.d.id)!.state).toBe("open");
    host.emit("event", { type: "request", sessionId: closed.s.id, request: {} });
    expect(store.duckRow(closed.d.id)!.state).toBe("open");
  });

  it("opens when a running Duckling reports in, not for one already done or a first sighting", () => {
    const { store, host, duck } = rig();
    const c = duck("Ada", "closed");
    const status = (status: string) => ({
      type: "status",
      sessionId: c.s.id,
      status: "idle",
      ducklings: { items: [{ id: "t1", status }] },
    });
    host.emit("event", status("done")); // first sighting (a restarted host rebuilding): no wake
    expect(store.duckRow(c.d.id)!.state).toBe("closed");
    host.emit("event", status("running"));
    expect(store.duckRow(c.d.id)!.state).toBe("closed");
    host.emit("event", status("done"));
    expect(store.duckRow(c.d.id)!.state).toBe("open");
  });

  it("leaves an archived chat's Duck closed", () => {
    const { store, host, duck } = rig();
    const c = duck("Ada", "closed");
    rawDbForTests(store).prepare("UPDATE sessions SET archived_at=? WHERE id=?").run(new Date().toISOString(), c.s.id);
    host.emit("event", { type: "request", sessionId: c.s.id, request: {} });
    expect(store.duckRow(c.d.id)!.state).toBe("closed");
  });
});
