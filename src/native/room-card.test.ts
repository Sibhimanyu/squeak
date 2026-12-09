import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { renderCard } from "./agent-tools.js";
import { Room, toRoomPost } from "./room.js";
import { NativeStore } from "./store.js";
import { rawDbForTests } from "./store-test-support.js";
import { MIGRATIONS } from "./store-schema.js";
import type { RoomCard } from "../shared/pond-documents.js";

const before = process.env.SQUEAK_ROOM_CARDS;
afterEach(() => {
  if (before === undefined) delete process.env.SQUEAK_ROOM_CARDS;
  else process.env.SQUEAK_ROOM_CARDS = before;
});

const CARD: RoomCard = {
  headline: "Greenroom 1.11.0 is out",
  status: "Ready to try",
  points: ["Full-screen editor", "Recordings survive a crash"],
  forYou: "Update from the app.",
  details: "The longer write-up.",
};

function rig() {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "room-card-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const room = new Room({ store, ownerName: () => "Sam", members: () => 1, deliver: async () => {} });
  const s = store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title: "Pip" });
  const d = store.createDuck({ projectId: project.id, name: "Pip" });
  store.attachSessionToDuck(d.id, s.id);
  const post = (card?: RoomCard) =>
    room.agentPost(s, { kind: "message", text: renderCard(CARD), ...(card ? { card } : {}) })!;
  return { store, room, post, pid: project.id };
}

describe("room post cards (17.1b)", () => {
  it("a new database has a nullable card column", () => {
    const store = new NativeStore(":memory:");
    const col = (
      rawDbForTests(store).prepare("PRAGMA table_info(room_posts)").all() as { name: string; notnull: number }[]
    ).find((c) => c.name === "card");
    expect(col?.notnull).toBe(0);
    expect(rawDbForTests(store).pragma("user_version", { simple: true })).toBe(MIGRATIONS.length);
  });

  it("flag on: a card post round-trips, served with card; text is the plain rendering and details is the full body", () => {
    process.env.SQUEAK_ROOM_CARDS = "on";
    const r = rig();
    r.post(CARD);
    const [row] = r.store.roomPosts(r.pid, { limit: 5 });
    expect(JSON.parse(row!.card!)).toEqual(CARD);
    expect(row!.fullBody).toBe("The longer write-up.");
    const served = toRoomPost(row!);
    expect(served.card).toEqual(CARD);
    expect(served.text).toBe(renderCard(CARD));
    expect(r.room.page(r.pid, {}).posts[0]!.card).toEqual(CARD);
  });

  it("a post with no card, or one that is not a card, stores none (an old post is drawn as a card, 17.7)", () => {
    process.env.SQUEAK_ROOM_CARDS = "on";
    const r = rig();
    r.post();
    r.post({ ...CARD, status: "Shipped" } as unknown as RoomCard);
    for (const row of r.store.roomPosts(r.pid, { limit: 5 })) expect(row.card).toBeNull();
  });

  it("corrupt card JSON reads as null and never throws", () => {
    process.env.SQUEAK_ROOM_CARDS = "on";
    const r = rig();
    r.post(CARD);
    rawDbForTests(r.store).exec("UPDATE room_posts SET card='{not json'");
    const [row] = r.store.roomPosts(r.pid, { limit: 5 });
    expect(() => toRoomPost(row!)).not.toThrow();
    // Not the stored card: the legacy card made from the post's own text (17.7).
    expect(toRoomPost(row!).card).not.toEqual(CARD);
  });

  it("editing a card post drops its card (the text no longer matches it)", () => {
    process.env.SQUEAK_ROOM_CARDS = "on";
    process.env.SQUEAK_ROOM_POST_THREADS = "on";
    try {
      const r = rig();
      const row = r.post(CARD);
      expect(r.store.editRoomPost(row.id, "Changed text", Date.now())).toBe(true);
      expect(r.store.roomPostById(row.id)!.card).toBeNull();
    } finally {
      delete process.env.SQUEAK_ROOM_POST_THREADS;
    }
  });
});
