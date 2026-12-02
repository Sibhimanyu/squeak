import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { initFlags } from "../squeak/flags.js";
import { NativeStore } from "./store.js";
import { rawDbForTests } from "./store-test-support.js";

const KEY = "room-post-threads-backfill";
const BACKUP = `backup-before-${KEY}`;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "squeak-threads-"));

afterEach(() => {
  delete process.env.SQUEAK_ROOM_POST_THREADS;
  initFlags(os.tmpdir());
});

function post(s: NativeStore, projectId: string, id: string, replyTo: string | null = null) {
  return s.addRoomPost({
    id,
    projectId,
    authorKind: "person",
    authorId: "m1",
    authorName: "Asha",
    sessionId: null,
    kind: "message",
    level: "room",
    text: `text ${id}`,
    toSessionId: null,
    replyTo,
    at: 1,
  });
}

/** A database as the last release left it: posts with replies, no thread columns, no backfill key. */
function oldDatabase(file: string): string {
  const s = new NativeStore(file);
  const p = s.createProject({ name: "kept", rootPath: "/tmp/kept", defaultBranch: "main" });
  post(s, p.id, "root");
  post(s, p.id, "r1", "root");
  post(s, p.id, "r2", "r1");
  post(s, p.id, "lone");
  post(s, p.id, "orphan", "missing");
  rawDbForTests(s).exec("UPDATE room_posts SET thread_of=NULL");
  rawDbForTests(s).exec(`DELETE FROM host_migrations WHERE name IN ('${KEY}','${BACKUP}')`);
  s.close();
  fs.rmSync(`${file}.${BACKUP}`, { force: true });
  return p.id;
}

describe("room post threads: columns and backfill (19.1)", () => {
  it("adds the columns and the reactions table, and a rerun is a no-op", () => {
    const file = path.join(tmp(), "native.db");
    const a = new NativeStore(file);
    const cols = (rawDbForTests(a).prepare("PRAGMA table_info(room_posts)").all() as Array<{ name: string }>).map(
      (c) => c.name,
    );
    expect(cols).toEqual(expect.arrayContaining(["thread_of", "edited_at", "deleted_at"]));
    expect(
      rawDbForTests(a).prepare("SELECT name FROM sqlite_master WHERE name='room_post_reactions'").get(),
    ).toBeTruthy();
    // a database a dev build already gave a column to still opens
    rawDbForTests(a).pragma(
      `user_version = ${(rawDbForTests(a).pragma("user_version", { simple: true }) as number) - 1}`,
    );
    a.close();
    const b = new NativeStore(file);
    expect(rawDbForTests(b).pragma("user_version", { simple: true })).toBeGreaterThan(0);
    b.close();
  });

  it("backfills each reply with the root of its chain, after a copy; a post in no thread stays empty", () => {
    const file = path.join(tmp(), "native.db");
    oldDatabase(file);
    const s = new NativeStore(file);
    expect(s.backfillPostThreads()).toBe(3);
    const t = (id: string) => s.roomPostById(id)?.threadOf;
    expect(t("r1")).toBe("root");
    expect(t("r2")).toBe("root");
    expect(t("orphan")).toBe("missing");
    expect(t("root")).toBeNull();
    expect(t("lone")).toBeNull();
    expect(fs.existsSync(`${file}.${BACKUP}`)).toBe(true);
    const copy = new NativeStore(`${file}.${BACKUP}`);
    expect(copy.roomPostById("r2")?.threadOf).toBeNull();
    copy.close();
    s.close();
  });

  it("runs once: a second run changes nothing and makes no second copy", () => {
    const file = path.join(tmp(), "native.db");
    oldDatabase(file);
    const s = new NativeStore(file);
    s.backfillPostThreads();
    const mtime = fs.statSync(`${file}.${BACKUP}`).mtimeMs;
    expect(s.backfillPostThreads()).toBe(0);
    expect(fs.statSync(`${file}.${BACKUP}`).mtimeMs).toBe(mtime);
    expect(s.migrationDone(KEY)).toBe(true);
    s.close();
  });

  it("a failed backup changes nothing and records nothing; the next start does it", () => {
    class Failing extends NativeStore {
      protected override copyDatabase(dest: string): void {
        fs.writeFileSync(dest, "half a copy");
        throw new Error("disk full");
      }
    }
    const file = path.join(tmp(), "native.db");
    oldDatabase(file);
    const bad = new Failing(file);
    expect(bad.backfillPostThreads()).toBeNull();
    expect(bad.roomPostById("r2")?.threadOf).toBeNull();
    expect(bad.migrationDone(KEY)).toBe(false);
    bad.close();
    expect(fs.existsSync(`${file}.${BACKUP}`)).toBe(false);
    const good = new NativeStore(file);
    expect(good.backfillPostThreads()).toBe(3);
    good.close();
  });

  it("a new reply joins its parent's thread only with the flag on", () => {
    const s = new NativeStore(":memory:");
    const p = s.createProject({ name: "p", rootPath: "/tmp/p", defaultBranch: "main" });
    process.env.SQUEAK_ROOM_POST_THREADS = "off";
    post(s, p.id, "root");
    expect(post(s, p.id, "off1", "root").threadOf).toBeNull();
    process.env.SQUEAK_ROOM_POST_THREADS = "on";
    expect(post(s, p.id, "r1", "root").threadOf).toBe("root");
    expect(post(s, p.id, "r2", "r1").threadOf).toBe("root");
    expect(s.roomPostById("r2")?.threadOf).toBe("root");
    expect(post(s, p.id, "plain").threadOf).toBeNull();
  });

  it("reactions: one row per person, emoji and post; toggled off; gone with the post", () => {
    const s = new NativeStore(":memory:");
    const p = s.createProject({ name: "p", rootPath: "/tmp/p", defaultBranch: "main" });
    post(s, p.id, "a");
    expect(s.setPostReaction("a", "m1", "👀", true, 1)).toBe(true);
    expect(s.setPostReaction("a", "m1", "👀", true, 2)).toBe(false);
    expect(s.setPostReaction("a", "m2", "👀", true, 3)).toBe(true);
    expect(s.setPostReaction("nope", "m2", "👀", true, 3)).toBe(false);
    expect(s.postReactions(["a", "b"]).get("a")).toEqual({ "👀": ["m1", "m2"] });
    expect(s.setPostReaction("a", "m1", "👀", false, 4)).toBe(true);
    expect(s.postReactions(["a"]).get("a")).toEqual({ "👀": ["m2"] });
    s.deleteRoomPost("a");
    expect(s.postReactions(["a"]).size).toBe(0);
  });

  it("edit sets editedAt; delete leaves a tombstone and drops reactions; an edit of a deleted post does nothing", () => {
    const s = new NativeStore(":memory:");
    const p = s.createProject({ name: "p", rootPath: "/tmp/p", defaultBranch: "main" });
    post(s, p.id, "a");
    expect(s.editRoomPost("a", "text a", 5)).toBe(false);
    expect(s.editRoomPost("a", "fixed", 5)).toBe(true);
    expect(s.roomPostById("a")).toMatchObject({ text: "fixed", editedAt: 5, deletedAt: null });
    s.setPostReaction("a", "m1", "✅", true, 6);
    expect(s.tombstoneRoomPost("a", 9)).toBe(true);
    expect(s.tombstoneRoomPost("a", 10)).toBe(false);
    expect(s.roomPostById("a")).toMatchObject({ text: "", deletedAt: 9 });
    expect(s.postReactions(["a"]).size).toBe(0);
    expect(s.editRoomPost("a", "again", 11)).toBe(false);
  });
});
