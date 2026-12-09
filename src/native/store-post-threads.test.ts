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
});
