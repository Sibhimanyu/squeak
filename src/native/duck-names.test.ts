import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { DUCK_NAMES, pickDuckName } from "./duck-names.js";
import { Room } from "./room.js";
import { NativeStore } from "./store.js";
import { rawDbForTests } from "./store-test-support.js";

function rig() {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "names-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const chat = (title: string) =>
    store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title });
  return { store, dir, project, chat, room: new Room({ store, ownerName: () => "Sam" }) };
}

describe("Duck names from the host", () => {
  it("pickDuckName is deterministic and skips taken names", () => {
    const a = pickDuckName("seed-1", []);
    expect(pickDuckName("seed-1", [])).toBe(a);
    expect(DUCK_NAMES).toContain(a);
    expect(pickDuckName("seed-1", [a.toUpperCase()])).not.toBe(a);
  });

  it("gives every chat's Duck a short name, unique in the Pond, kept once assigned", () => {
    const r = rig();
    const ids = Array.from({ length: 60 }, (_, i) => r.chat(`Rebuild and Improve Website Content ${i}`).id);
    const ducks = ids.map((id) => r.store.duckForSession(id, r.project.id)!);
    const names = ducks.map((d) => d.name!);
    expect(names.every((n) => n && n.length <= 12 && !n.startsWith("Rebuild"))).toBe(true);
    expect(new Set(names.map((n) => n.toLowerCase())).size).toBe(60);
    const again = ids.map((id) => r.store.duckBySession(id)!.name);
    expect(again).toEqual(names);
  });

  it("a rename sticks; clearing the name hands back a host name", () => {
    const r = rig();
    const s = r.chat("Zoom SDK video fix");
    r.room.setDuck(s.id, { name: "Scout" });
    expect(r.store.duckBySession(s.id)!.name).toBe("Scout");
    const cleared = r.room.setDuck(s.id, { name: null });
    expect(cleared.name).toBeTruthy();
    expect(cleared.name).not.toBe("Scout");
  });
});

describe("Duck-to-Duck posts name the receiver", () => {
  it("toName is the receiving Duck's name, never missing when the chat exists", () => {
    const r = rig();
    const from = r.chat("A");
    const to = r.chat("Zoom SDK video fix");
    const toDuck = r.store.duckForSession(to.id, r.project.id)!;
    r.store.duckForSession(from.id, r.project.id);
    const base = {
      projectId: r.project.id,
      author: { kind: "agent" as const, id: from.id, name: "A" },
      sessionId: from.id,
      kind: "message" as const,
      level: "agents" as const,
    };
    const row = r.room.post({ ...base, text: "hi", toSessionId: to.id });
    expect(r.room.toPosts(r.project.id, [row])[0]!.toName).toBe(toDuck.name);
    const loose = r.chat("Loose chat");
    rawDbForTests(r.store).prepare("DELETE FROM duck_sessions WHERE session_id=?").run(loose.id);
    const row2 = r.room.post({ ...base, text: "yo", toSessionId: loose.id });
    expect(r.room.toPosts(r.project.id, [row2])[0]!.toName).toBe("A Duck");
  });
});

describe("A Closed Duck keeps its name", () => {
  it("Closed keeps the name, which stays taken; reopening keeps it too", () => {
    const r = rig();
    const s = r.chat("Fix the login");
    const duck = r.store.duckForSession(s.id, r.project.id)!;
    const worn = duck.name!;
    r.room.setOpen(s.id, false);
    const off = r.store.duckRow(duck.id)!;
    expect(r.store.duckRow(duck.id)!.name).toBe(worn);
    expect(r.room.duckView(off).name).toBe(worn);
    expect(r.room.duckView(off).heading).toBe(worn);
    // The name stays taken: a fresh Duck of the Pond never gets it.
    for (let i = 0; i < 40; i++) expect(r.store.freshDuckName(r.project.id, `seed-${i}`)).not.toBe(worn);
    r.room.setOpen(s.id, true);
    expect(r.store.duckRow(duck.id)!.name).toBe(worn);
  });

  it("names are unique among every Duck of the Pond, Closed ones too", () => {
    const r = rig();
    const ids = Array.from({ length: DUCK_NAMES.length }, (_, i) => r.chat(`Chat ${i}`).id);
    const ducks = ids.map((id) => r.store.duckForSession(id, r.project.id)!);
    expect(new Set(ducks.map((d) => d.name!.toLowerCase())).size).toBe(ducks.length);
    // Rest half of them: they keep their names, so a newcomer cannot take one, and no name ever has a digit.
    for (const id of ids.slice(0, 60)) r.room.setOpen(id, false);
    const extra = r.chat("Newcomer");
    const nd = r.store.duckForSession(extra.id, r.project.id)!;
    expect(ducks.map((d) => d.name)).not.toContain(nd.name);
    // More Ducks than the pool, Open and Closed: still no digits, still unique.
    for (let i = 0; i < 20; i++) r.chat(`More ${i}`);
    for (const id of ids.slice(0, 60)) r.room.setOpen(id, true);
    const all = r.store.listDucks(r.project.id);
    expect(all.length).toBeGreaterThan(DUCK_NAMES.length);
    expect(all.every((d) => d.name && !/\d/.test(d.name))).toBe(true);
    expect(new Set(all.map((d) => d.name!.toLowerCase())).size).toBe(all.length);
  });

  it("a post keeps the name its Duck wore", () => {
    const r = rig();
    const s = r.chat("Fix the login");
    const duck = r.store.duckForSession(s.id, r.project.id)!;
    const worn = duck.name!;
    const row = r.room.agentPost(s, { kind: "message", text: "hello" })!;
    r.room.setOpen(s.id, false);
    expect(r.room.toPosts(r.project.id, [row])[0]!.author.name).toBe(worn);
    // A stored-name-less row falls back to the last name, then the title.
    rawDbForTests(r.store).prepare("UPDATE room_posts SET author_name='' WHERE id=?").run(row.id);
    const bare = r.store.roomPostById(row.id)!;
    expect(r.room.senderName(bare)).toBe(worn);
    rawDbForTests(r.store).prepare("UPDATE ducks SET name=NULL, last_name=NULL WHERE id=?").run(duck.id);
    expect(r.room.senderName(bare)).toBe("Fix the login");
  });

  it("new @mentions route by a Closed Duck's kept name", () => {
    const r = rig();
    const s = r.chat("Fix the login");
    const duck = r.store.duckForSession(s.id, r.project.id)!;
    const worn = duck.name!;
    r.room.setOpen(s.id, false);
    const off = r.store.duckRow(duck.id)!;
    expect(r.store.listDucks(r.project.id).some((d) => d.name === worn)).toBe(true);
    expect(r.store.duckNames(off)).toContain(worn);
  });
});
