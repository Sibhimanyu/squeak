import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";

import { NativeStore } from "./store.js";
import { rawDbForTests } from "./store-test-support.js";

const BACKUP = "backup-before-idempotency-keys";

function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "squeak-idem-"));
}

/** A database as the last release left it: every migration but the idempotency table and the ones after it. */
function oldDatabase(file: string): void {
  const s = new NativeStore(file);
  s.createProject({ name: "kept", rootPath: "/tmp/kept", defaultBranch: "main" });
  rawDbForTests(s).exec("DROP TABLE idempotency_keys");
  rawDbForTests(s).exec(`DELETE FROM host_migrations WHERE name='${BACKUP}'`);
  const version = rawDbForTests(s).pragma("user_version", { simple: true }) as number;
  rawDbForTests(s).pragma(`user_version = ${version - 10}`);
  s.close();
  fs.rmSync(`${file}.${BACKUP}`, { force: true });
}

describe("idempotency_keys", () => {
  it("stores a key by scope, keeps the first result, and purges by age", () => {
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

  it("a database without the table upgrades cleanly: copied once first, the copy recorded, the data kept", () => {
    const dir = tmp();
    const file = path.join(dir, "native.db");
    oldDatabase(file);
    const before = new Database(file, { readonly: true });
    expect(before.prepare("SELECT name FROM sqlite_master WHERE name='idempotency_keys'").get()).toBeUndefined();
    before.close();

    const s = new NativeStore(file);
    expect(s.listProjects().map((p) => p.name)).toEqual(["kept"]);
    expect(s.migrationDone(BACKUP)).toBe(true);
    s.idempotencyPut("p:m", "key-00000002", "r", 1);
    expect(s.idempotencyGet("p:m", "key-00000002")).toBe("r");
    s.close();

    // The copy is the database as it was: it has the project and not the table.
    const copy = new Database(`${file}.${BACKUP}`, { readonly: true });
    expect(copy.prepare("SELECT name FROM projects").all()).toEqual([{ name: "kept" }]);
    expect(copy.prepare("SELECT name FROM sqlite_master WHERE name='idempotency_keys'").get()).toBeUndefined();
    copy.close();
    expect(fs.existsSync(`${file}.${BACKUP}.partial`)).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("copies once: a later open never touches the copy, and a copy already there is not overwritten", () => {
    const dir = tmp();
    const file = path.join(dir, "native.db");
    oldDatabase(file);
    fs.writeFileSync(`${file}.${BACKUP}`, "an earlier copy");
    new NativeStore(file).close();
    expect(fs.readFileSync(`${file}.${BACKUP}`, "utf8")).toBe("an earlier copy");
    const mtime = fs.statSync(`${file}.${BACKUP}`).mtimeMs;
    new NativeStore(file).close();
    expect(fs.statSync(`${file}.${BACKUP}`).mtimeMs).toBe(mtime);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("a backup that fails still opens the store with the table, leaves no partial and records nothing; the next open copies", () => {
    class Failing extends NativeStore {
      protected override copyDatabase(dest: string): void {
        fs.writeFileSync(dest, "half a copy");
        throw new Error("disk full");
      }
    }
    const dir = tmp();
    const file = path.join(dir, "native.db");
    oldDatabase(file);
    const s = new Failing(file);
    expect(s.listProjects().map((p) => p.name)).toEqual(["kept"]);
    s.idempotencyPut("p:m", "key-00000004", "r", 1);
    expect(s.idempotencyGet("p:m", "key-00000004")).toBe("r");
    expect(s.migrationDone(BACKUP)).toBe(false);
    s.close();
    expect(fs.existsSync(`${file}.${BACKUP}.partial`)).toBe(false);
    expect(fs.existsSync(`${file}.${BACKUP}`)).toBe(false);

    const again = new NativeStore(file);
    expect(again.migrationDone(BACKUP)).toBe(true);
    expect(again.listProjects().map((p) => p.name)).toEqual(["kept"]);
    again.close();
    expect(fs.existsSync(`${file}.${BACKUP}`)).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("a new database makes no copy (nothing to lose) and still has the table", () => {
    const dir = tmp();
    const file = path.join(dir, "native.db");
    const s = new NativeStore(file);
    s.idempotencyPut("p:m", "key-00000003", "r", 1);
    expect(s.idempotencyGet("p:m", "key-00000003")).toBe("r");
    s.close();
    expect(fs.existsSync(`${file}.${BACKUP}`)).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
