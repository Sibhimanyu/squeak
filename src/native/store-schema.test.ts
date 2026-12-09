import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";

import { authorKindOf } from "./types.js";
import { KEEP_BACKUPS, MIGRATIONS, backupBeforeMigration, pruneBackups } from "./store-schema.js";
import { NativeStore } from "./store.js";
import { rawDbForTests } from "./store-test-support.js";

/**
 * Characterisation of native.db's schema (05.3): what a new store, and an old-shape database that migrates, end up with.
 * It pins the whole result (tables, columns, indexes, user_version, one-time rows) so the schema module split is a pure move.
 */
type Db = InstanceType<typeof Database>;

const tmp = (): string => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "native-schema-")), "native.db");

/** Everything that defines the schema, in a stable order; the host_migrations timestamps are the only thing left out. */
function dump(db: Db): unknown {
  const master = db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name").all() as {
    type: string;
    name: string;
    tbl_name: string;
    sql: string | null;
  }[];
  const columns: Record<string, unknown> = {};
  for (const t of master.filter((m) => m.type === "table" && !m.name.startsWith("sqlite_"))) {
    columns[t.name] = db.prepare(`PRAGMA table_info(${JSON.stringify(t.name)})`).all();
  }
  const indexes: Record<string, unknown> = {};
  for (const t of master.filter((m) => m.type === "table" && !m.name.startsWith("sqlite_"))) {
    indexes[t.name] = db.prepare(`PRAGMA index_list(${JSON.stringify(t.name)})`).all();
  }
  return {
    userVersion: db.pragma("user_version", { simple: true }),
    master,
    columns,
    indexes,
    hostMigrations: (db.prepare("SELECT name FROM host_migrations ORDER BY name").all() as { name: string }[]).map(
      (r) => r.name,
    ),
  };
}

/** A database as an older release left it: the first `n` migrations applied, nothing else. */
function oldShape(file: string, n: number): void {
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  for (let v = 0; v < n; v++) {
    const step = MIGRATIONS[v]!;
    if (typeof step === "string") db.exec(step);
    else step(db);
    db.pragma(`user_version = ${v + 1}`);
  }
  db.close();
}

describe("native.db schema", () => {
  it("a new in-memory store has exactly this schema", () => {
    const store = new NativeStore(":memory:");
    expect(dump(rawDbForTests(store))).toMatchSnapshot();
  });

  it("the tables the store makes on first use (not as migrations) have exactly this schema", () => {
    const store = new NativeStore(":memory:");
    store.markOnce("k", 1);
    store.markRoomBackfilled("p", 1);
    store.roomTaskRows("p");
    store.roomAttachmentsOf([]);
    store.roomAttachmentsOf(["x"]);
    const db = rawDbForTests(store);
    const lazy = db
      .prepare(
        "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name IN ('once_flags','room_backfill','room_tasks','room_tasks_project','room_attachments','room_attachments_post','search_fts','ducks','session_ducks','duck_sessions','duck_aliases','duck_streams','ducks_project','duck_sessions_duck','duck_streams_workspace') ORDER BY name",
      )
      .all();
    expect(lazy).toMatchSnapshot();
    expect(dump(db)).toMatchSnapshot();
  });

  it("a new store is at the last version and records every backup key", () => {
    const store = new NativeStore(":memory:");
    const db = rawDbForTests(store);
    expect(db.pragma("user_version", { simple: true })).toBe(MIGRATIONS.length);
    for (const name of [
      "backup-before-idempotency-keys",
      "backup-before-memory-entries",
      "backup-before-chat-item-author",
      "backup-before-room-post-card",
      "backup-before-work-state",
      "backup-before-work-cursor",
      "backup-before-attention-marker",
    ]) {
      expect(store.migrationDone(name)).toBe(true);
    }
  });

  for (const back of [MIGRATIONS.length - 1, MIGRATIONS.length - 10, Math.floor(MIGRATIONS.length / 2), 1]) {
    it(`an old database at version ${back} migrates to the same schema as a new one`, () => {
      const file = tmp();
      oldShape(file, back);
      const store = new NativeStore(file);
      const fresh = new NativeStore(":memory:");
      const got = dump(rawDbForTests(store)) as { hostMigrations: string[]; userVersion: number };
      const want = dump(rawDbForTests(fresh)) as { hostMigrations: string[]; userVersion: number };
      expect(got.userVersion).toBe(MIGRATIONS.length);
      expect({ ...got, hostMigrations: [] }).toEqual({ ...want, hostMigrations: [] });
      // The backup copies it made: one per backup step it had not passed (never for a database at version 0), all kept:
      // a start's own copies are never pruned (the first is the pre-batch restore point).
      const copies = fs.readdirSync(path.dirname(file)).filter((f) => f.startsWith("native.db.backup-before-"));
      const made = [
        [MIGRATIONS.length - 13, "native.db.backup-before-idempotency-keys"],
        [MIGRATIONS.length - 12, "native.db.backup-before-memory-entries"],
        [MIGRATIONS.length - 10, "native.db.backup-before-chat-item-author"],
        [MIGRATIONS.length - 9, "native.db.backup-before-room-post-card"],
        [MIGRATIONS.length - 3, "native.db.backup-before-work-state"],
        [MIGRATIONS.length - 2, "native.db.backup-before-work-cursor"],
        [MIGRATIONS.length - 1, "native.db.backup-before-attention-marker"],
      ]
        .filter(([i]) => (i as number) >= back)
        .map(([, n]) => n as string);
      expect(copies.sort()).toEqual([...made].sort());
    });
  }

  it("opening twice changes nothing", () => {
    const file = tmp();
    const a = new NativeStore(file);
    const first = dump(rawDbForTests(a));
    a.close();
    const b = new NativeStore(file);
    expect(dump(rawDbForTests(b))).toEqual(first);
  });
});

describe("pruneBackups", () => {
  it("keeps only the newest KEEP_BACKUPS native.db.backup-before-* files and leaves everything else", () => {
    const dbPath = tmp();
    const dir = path.dirname(dbPath);
    fs.writeFileSync(dbPath, "db");
    fs.writeFileSync(`${dbPath}-wal`, "wal");
    ["a", "b", "c", "d"].forEach((n, i) => {
      const f = `${dbPath}.backup-before-${n}`;
      fs.writeFileSync(f, n);
      const t = new Date(2026, 0, 1 + i);
      fs.utimesSync(f, t, t);
    });
    pruneBackups(dbPath, KEEP_BACKUPS);
    expect(fs.readdirSync(dir).sort()).toEqual(
      ["native.db", "native.db-wal", "native.db.backup-before-c", "native.db.backup-before-d"].sort(),
    );
  });

  it("backupBeforeMigration prunes after a successful copy, keeping the new one", () => {
    const dbPath = tmp();
    const s = new NativeStore(dbPath);
    const db = rawDbForTests(s);
    for (let i = 0; i < 3; i++) {
      const f = `${dbPath}.backup-before-old${i}`;
      fs.writeFileSync(f, "x");
      const t = new Date(2020, 0, 1 + i);
      fs.utimesSync(f, t, t);
    }
    expect(backupBeforeMigration(db, dbPath, "backup-before-fresh", (dest) => fs.writeFileSync(dest, "snap"))).toBe(
      true,
    );
    const left = fs.readdirSync(path.dirname(dbPath)).filter((f) => f.includes("backup-before"));
    expect(left.sort()).toEqual(["native.db.backup-before-fresh", "native.db.backup-before-old2"]);
  });
});

describe("merged store guards", () => {
  it("idempotency keys are kept by scope, the first result wins, and purge works by age", () => {
    const s = new NativeStore(":memory:");
    s.idempotencyPut("pond:a", "key-00000001", "duck-1", 1000);
    s.idempotencyPut("pond:a", "key-00000001", "duck-2", 2000);
    s.idempotencyPut("pond:b", "key-00000001", "duck-3", 3000);
    expect(s.idempotencyGet("pond:a", "key-00000001")).toBe("duck-1");
    expect(s.idempotencyGet("pond:b", "key-00000001")).toBe("duck-3");
    s.idempotencyPurge(2500);
    expect(s.idempotencyGet("pond:a", "key-00000001")).toBeUndefined();
    expect(s.idempotencyGet("pond:b", "key-00000001")).toBe("duck-3");
  });

  it("a backup that fails still opens the store, leaves no partial and records nothing; the next open copies once", () => {
    const BACKUP = "backup-before-idempotency-keys";
    class Failing extends NativeStore {
      protected override copyDatabase(dest: string): void {
        fs.writeFileSync(dest, "half a copy");
        throw new Error("disk full");
      }
    }
    const file = tmp();
    const old = new NativeStore(file);
    old.createProject({ name: "kept", rootPath: "/tmp/kept", defaultBranch: "main" });
    rawDbForTests(old).exec("DROP TABLE idempotency_keys");
    rawDbForTests(old).exec(`DELETE FROM host_migrations WHERE name='${BACKUP}'`);
    rawDbForTests(old).pragma(
      `user_version = ${(rawDbForTests(old).pragma("user_version", { simple: true }) as number) - 13}`,
    );
    old.close();
    fs.rmSync(`${file}.${BACKUP}`, { force: true });

    const s = new Failing(file);
    expect(s.listProjects().map((p) => p.name)).toEqual(["kept"]);
    expect(s.migrationDone(BACKUP)).toBe(false);
    s.close();
    expect(fs.existsSync(`${file}.${BACKUP}.partial`)).toBe(false);
    expect(fs.existsSync(`${file}.${BACKUP}`)).toBe(false);
    const again = new NativeStore(file);
    expect(again.migrationDone(BACKUP)).toBe(true);
    again.close();
    expect(fs.existsSync(`${file}.${BACKUP}`)).toBe(true);
  });

  it("an old database without author columns reads the owner's row as the owner and a guest's as a person", () => {
    const file = tmp();
    const s0 = new NativeStore(file);
    const session = s0.createSession({ cwd: "/tmp", agent: "claude", model: "m", permissionMode: "default" });
    s0.appendMessage(session.id, "user", "user/text", { text: "mine" });
    s0.appendMessage(session.id, "user", "user/text", { text: "hers" }, { id: "m1", name: "Asha" });
    const raw = rawDbForTests(s0);
    raw.exec("ALTER TABLE messages DROP COLUMN author_kind; ALTER TABLE queue DROP COLUMN author_kind");
    s0.close();
    const s = new NativeStore(file);
    const [mine, hers] = s.messagesAfter(session.id, 0);
    expect(authorKindOf(mine!)).toBe("owner");
    expect(hers!.author).toEqual({ id: "m1", name: "Asha" });
    expect(authorKindOf(hers!)).toBe("person");
    s.close();
  });
});
