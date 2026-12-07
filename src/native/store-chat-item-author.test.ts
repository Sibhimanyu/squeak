import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { NativeStore } from "./store.js";
import { authorKindOf } from "./types.js";
import { rawDbForTests } from "./store-test-support.js";

const KEY = "chat-item-author-kinds";
const BACKUP = `backup-before-${KEY}`;
const COLUMN_BACKUP = "backup-before-chat-item-author";
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "squeak-author-"));
const cols = (s: NativeStore, table: string) =>
  (rawDbForTests(s).prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);

/** A database as the last release left it: no `author_kind` column, a guest's message and the owner's. */
function oldDatabase(file: string): string {
  const s = new NativeStore(file);
  const session = s.createSession({ cwd: "/tmp", agent: "claude", model: "m", permissionMode: "default" });
  s.appendMessage(session.id, "user", "user/text", { text: "mine" });
  s.appendMessage(session.id, "user", "user/text", { text: "hers" }, { id: "m1", name: "Asha" });
  s.enqueue(session.id, "queued mine");
  rawDbForTests(s).exec("UPDATE messages SET author_kind=NULL; UPDATE queue SET author_kind=NULL");
  rawDbForTests(s).exec("ALTER TABLE messages DROP COLUMN author_kind; ALTER TABLE queue DROP COLUMN author_kind");
  rawDbForTests(s).pragma(
    `user_version = ${(rawDbForTests(s).pragma("user_version", { simple: true }) as number) - 10}`,
  );
  rawDbForTests(s).exec(`DELETE FROM host_migrations WHERE name IN ('${KEY}','${BACKUP}','${COLUMN_BACKUP}')`);
  rawDbForTests(s).exec("ALTER TABLE room_posts DROP COLUMN card");
  s.close();
  for (const b of [BACKUP, COLUMN_BACKUP]) fs.rmSync(`${file}.${b}`, { force: true });
  return session.id;
}

describe("chat item authors: column, old rows and backfill (21.8)", () => {
  it("a new database has the column on messages and the queue", () => {
    const s = new NativeStore(":memory:");
    expect(cols(s, "messages")).toContain("author_kind");
    expect(cols(s, "queue")).toContain("author_kind");
  });

  it("an old database gets the column after a copy; the owner's old row reads as the owner, a guest's as a person", () => {
    const file = path.join(tmp(), "native.db");
    const id = oldDatabase(file);
    const s = new NativeStore(file);
    expect(cols(s, "messages")).toContain("author_kind");
    expect(fs.existsSync(`${file}.${COLUMN_BACKUP}`)).toBe(true);
    const [mine, hers] = s.messagesAfter(id, 0);
    expect(mine!.author).toBeUndefined();
    expect(authorKindOf(mine!)).toBe("owner");
    expect(hers!.author).toEqual({ id: "m1", name: "Asha" });
    expect(authorKindOf(hers!)).toBe("person");
    expect(s.queued(id)[0]!.author).toBeUndefined();
    s.close();
  });

  it("the backfill marks old rows after a copy, and still reads the same", () => {
    const file = path.join(tmp(), "native.db");
    const id = oldDatabase(file);
    const s = new NativeStore(file);
    expect(s.backfillAuthorKinds()).toBe(3);
    const kinds = rawDbForTests(s).prepare("SELECT author_kind AS k FROM messages ORDER BY seq").all() as Array<{
      k: string;
    }>;
    expect(kinds.map((r) => r.k)).toEqual(["owner", "person"]);
    const [mine, hers] = s.messagesAfter(id, 0);
    expect(authorKindOf(mine!)).toBe("owner");
    expect(authorKindOf(hers!)).toBe("person");
    expect(fs.existsSync(`${file}.${BACKUP}`)).toBe(true);
    const copy = new NativeStore(`${file}.${BACKUP}`);
    expect(rawDbForTests(copy).prepare("SELECT author_kind AS k FROM messages ORDER BY seq").all()).toEqual([
      { k: null },
      { k: null },
    ]);
    copy.close();
    s.close();
  });

  it("a second run is a no-op and makes no second copy", () => {
    const file = path.join(tmp(), "native.db");
    oldDatabase(file);
    const s = new NativeStore(file);
    s.backfillAuthorKinds();
    const mtime = fs.statSync(`${file}.${BACKUP}`).mtimeMs;
    expect(s.backfillAuthorKinds()).toBe(0);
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
    expect(bad.backfillAuthorKinds()).toBeNull();
    expect(
      rawDbForTests(bad).prepare("SELECT COUNT(*) AS n FROM messages WHERE author_kind IS NOT NULL").get(),
    ).toEqual({ n: 0 });
    expect(bad.migrationDone(KEY)).toBe(false);
    bad.close();
    expect(fs.existsSync(`${file}.${BACKUP}`)).toBe(false);
    const good = new NativeStore(file);
    expect(good.backfillAuthorKinds()).toBe(3);
    good.close();
  });

  it("an author's kind is stored and read back (no kind means a person)", () => {
    const s = new NativeStore(":memory:");
    const session = s.createSession({ cwd: "/tmp", agent: "claude", model: "m", permissionMode: "default" });
    s.appendMessage(session.id, "user", "user/text", { text: "a" }, { kind: "duck", id: "d1", name: "Pixel" });
    s.appendMessage(session.id, "user", "user/text", { text: "b" }, { id: "m1", name: "Asha" });
    const [a, b] = s.messagesAfter(session.id, 0);
    expect(a!.author).toEqual({ kind: "duck", id: "d1", name: "Pixel" });
    expect(b!.author).toEqual({ id: "m1", name: "Asha" });
    expect(authorKindOf(b!)).toBe("person");
    // a Duck's line never makes the chat a shared one
    expect(s.hasGuestAuthor(session.id)).toBe(true);
    const only = s.createSession({ cwd: "/tmp", agent: "claude", model: "m", permissionMode: "default" });
    s.appendMessage(only.id, "user", "user/text", { text: "c" }, { kind: "room", id: "squeak", name: "Squeak" });
    expect(s.hasGuestAuthor(only.id)).toBe(false);
  });
});
