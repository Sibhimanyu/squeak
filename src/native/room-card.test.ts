import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { renderCard } from "./agent-tools.js";
import { isSqueakLine, Room, toRoomPost } from "./room.js";
import { NativeStore } from "./store.js";
import { rawDbForTests } from "./store-test-support.js";
import { MIGRATIONS } from "./store-schema.js";
import { isStreamSetupLine, roomDocOf, readRoomDoc } from "../shared/room-documents.js";
import { legacyRoomCard } from "../shared/pond-documents.js";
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
  const old = () =>
    store.addRoomPost({
      projectId: project.id,
      authorKind: "agent",
      authorId: null,
      authorName: "Pip",
      sessionId: s.id,
      kind: "message",
      level: "room",
      text: "Greenroom 1.11.0 is out. It brings the new full-screen editor, separate voices and chat with each take.",
      toSessionId: null,
      at: Date.now(),
    });
  return { store, room, post, old, pid: project.id };
}

describe("old Room history (17.7)", () => {
  const OLD = {
    authorKind: "agent",
    level: "room",
    kind: "message",
    text: "Greenroom 1.11.0 is out. It brings the new full-screen editor, separate voices and chat with each take.",
    summary: null,
    fullBody: null,
  };

  it("an old Duck post is a card: headline from its summary, Details from its full body", () => {
    const card = legacyRoomCard({
      ...OLD,
      kind: "handoff",
      summary: "Dot, please check the upload retry.",
      fullBody: "The whole note.",
    });
    expect(card).toEqual({
      headline: "Dot, please check the upload retry.",
      status: "Done",
      points: [],
      details: "The whole note.",
    });
  });

  it("with no summary the headline is the first sentence, and Details the whole text", () => {
    const card = legacyRoomCard(OLD)!;
    expect(card.headline).toBe("Greenroom 1.11.0 is out.");
    expect(card.details).toBe(OLD.text);
    expect(card.points).toEqual([]);
  });

  it("a long first sentence is cut at a word to fit the headline; a question needs you", () => {
    const long = legacyRoomCard({ ...OLD, text: `${"word ".repeat(40)}end` })!;
    expect(long.headline.length).toBeLessThanOrEqual(80);
    expect(long.headline.endsWith("…")).toBe(true);
    expect(legacyRoomCard({ ...OLD, text: "Should I ship it?" })!.status).toBe("Needs you");
  });

  it("people, Squeak, tasks and the agents level are not turned into cards", () => {
    expect(legacyRoomCard({ ...OLD, authorKind: "person" })).toBeNull();
    expect(legacyRoomCard({ ...OLD, authorKind: "squeak" })).toBeNull();
    expect(legacyRoomCard({ ...OLD, kind: "done" })).toBeNull();
    expect(legacyRoomCard({ ...OLD, level: "agents" })).toBeNull();
    expect(legacyRoomCard({ ...OLD, text: "  " })).toBeNull();
  });

  it("served: an old stored post gets a card with the flag on and none with it off; the Members' document too", () => {
    process.env.SQUEAK_ROOM_CARDS = "on";
    const r = rig();
    r.old();
    const [row] = r.store.roomPosts(r.pid, { limit: 5 });
    expect(row!.card).toBeNull();
    expect(toRoomPost(row!).card?.headline).toBe("Greenroom 1.11.0 is out.");
    expect(r.room.page(r.pid, {}).posts[0]!.card?.status).toBe("Done");
    expect(roomDocOf(row!, undefined, { cards: true })!.card?.headline).toBe("Greenroom 1.11.0 is out.");
    expect(roomDocOf(row!, undefined, {})).not.toHaveProperty("card");
    process.env.SQUEAK_ROOM_CARDS = "off";
    expect(toRoomPost(row!)).not.toHaveProperty("card");
  });

  it("old set-up, join and leave lines stay out of the feed, the sync and the Members' document", () => {
    process.env.SQUEAK_ROOM_CARDS = "on";
    const r = rig();
    const lines = [
      ["squeak", "set up a separate place to work: Login form"],
      ["squeak", "joined the separate work on Feat Billing"],
      ["agent", "left the separate work on Feat Billing"],
      ["squeak", "created Stream Login"],
    ] as const;
    for (const [kind, text] of lines)
      r.store.addRoomPost({
        projectId: r.pid,
        authorKind: kind,
        authorId: null,
        authorName: "Quiet Creek",
        sessionId: null,
        kind: "message",
        level: "room",
        text,
        toSessionId: null,
        at: Date.now(),
      });
    r.old();
    const rows = r.store.roomPosts(r.pid, { limit: 20 });
    expect(rows).toHaveLength(5);
    expect(r.room.page(r.pid, {}).posts.map((p) => p.text)).toEqual([OLD.text]);
    for (const row of rows.filter((x) => x.text !== OLD.text)) {
      expect(isSqueakLine(row)).toBe(true);
      expect(roomDocOf(row, undefined, { cards: true })).toBeNull();
    }
    // A Duck's real message that merely mentions a Stream is kept.
    expect(
      isStreamSetupLine({ authorKind: "agent", kind: "message", text: "I left the separate work on it for now" }),
    ).toBe(false);
  });
});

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

  it("flag off: nothing is stored and no card is served", () => {
    process.env.SQUEAK_ROOM_CARDS = "off";
    const r = rig();
    r.post(CARD);
    const [row] = r.store.roomPosts(r.pid, { limit: 5 });
    expect(row!.card).toBeNull();
    expect(toRoomPost(row!)).not.toHaveProperty("card");
    // A card stored while the flag was on is not served once it is off.
    process.env.SQUEAK_ROOM_CARDS = "on";
    r.post(CARD);
    process.env.SQUEAK_ROOM_CARDS = "off";
    for (const p of r.room.page(r.pid, {}).posts) expect(p).not.toHaveProperty("card");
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

  it("the Members' Room document carries card only with the flag on, and reads back", () => {
    process.env.SQUEAK_ROOM_CARDS = "on";
    const r = rig();
    r.post(CARD);
    const [row] = r.store.roomPosts(r.pid, { limit: 5 });
    const withCard = roomDocOf(row!, undefined, { cards: true })!;
    expect(withCard.card).toEqual(CARD);
    expect(readRoomDoc(JSON.parse(JSON.stringify(withCard)))!.card).toEqual(CARD);
    expect(roomDocOf(row!, undefined, {})).not.toHaveProperty("card");
    expect(readRoomDoc({ ...withCard, card: { headline: "x" } })!).not.toHaveProperty("card");
  });
});
