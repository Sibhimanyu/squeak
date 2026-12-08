import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";

import { FleetStore } from "../fleet/fleet-store.js";
import { CliqStore } from "./cliq-store.js";

// Characterisation of the Cliq card, pending and seen tables (05.16).
const dirs: string[] = [];
const stores: FleetStore[] = [];

function makeStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cliq-store-"));
  dirs.push(dir);
  const dbPath = path.join(dir, "bridge.db");
  const fleet = new FleetStore(dbPath);
  fleet.init();
  stores.push(fleet);
  const raw = new Database(dbPath);
  return { store: new CliqStore(fleet.sharedDb()), raw, dbPath };
}

afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("Cliq card table", () => {
  it("sets, overwrites and reads a card by message id", () => {
    const { store } = makeStore();
    expect(store.getCliqCard("m1")).toBeNull();
    store.setCliqCard("m1", { target: "s1", label: "A", turn: "t1" });
    store.setCliqCard("m1", { target: "s2", label: "B", turn: "t2" });
    expect(store.getCliqCard("m1")).toEqual({ target: "s2", label: "B", turn: "t2" });
  });

  it("drops cards older than 30 days on the next write", () => {
    const { store, raw } = makeStore();
    store.setCliqCard("old", { target: "s", label: "L", turn: "t" });
    raw.prepare(`UPDATE cliq_card SET created_at = datetime('now', '-31 days') WHERE message_id = 'old'`).run();
    store.setCliqCard("new", { target: "s", label: "L", turn: "t" });
    expect(store.getCliqCard("old")).toBeNull();
    expect(store.getCliqCard("new")).not.toBeNull();
  });
});

describe("Cliq pending table", () => {
  it("is taken once", () => {
    const { store } = makeStore();
    store.setCliqPending("m1", "hello");
    expect(store.takeCliqPending("m1")).toBe("hello");
    expect(store.takeCliqPending("m1")).toBeNull();
  });

  it("drops text older than a day on the next write", () => {
    const { store, raw } = makeStore();
    store.setCliqPending("old", "x");
    raw.prepare(`UPDATE cliq_pending SET created_at = datetime('now', '-2 days') WHERE message_id = 'old'`).run();
    store.setCliqPending("new", "y");
    expect(store.takeCliqPending("old")).toBeNull();
    expect(store.takeCliqPending("new")).toBe("y");
  });
});

describe("Cliq seen table", () => {
  it("remembers a signature", () => {
    const { store } = makeStore();
    expect(store.hasSeenCliqSignature("sig")).toBe(false);
    store.markCliqSignatureSeen("sig");
    store.markCliqSignatureSeen("sig");
    expect(store.hasSeenCliqSignature("sig")).toBe(true);
  });

  it("keeps a signature longer than the 7-day Room window, and forgets it after eight days", () => {
    const { store, raw } = makeStore();
    store.markCliqSignatureSeen("old");
    store.markCliqSignatureSeen("week");
    raw.prepare(`UPDATE cliq_seen SET seen_at = datetime('now', '-9 days') WHERE sig = 'old'`).run();
    raw.prepare(`UPDATE cliq_seen SET seen_at = datetime('now', '-7 days', '-1 hours') WHERE sig = 'week'`).run();
    store.markCliqSignatureSeen("new");
    expect(store.hasSeenCliqSignature("old")).toBe(false);
    expect(store.hasSeenCliqSignature("week")).toBe(true);
    expect(store.hasSeenCliqSignature("new")).toBe(true);
  });
});

describe("an install that already has rows", () => {
  it("reads them through CliqStore, tables created the old way", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cliq-store-"));
    dirs.push(dir);
    const dbPath = path.join(dir, "bridge.db");
    const legacy = new Database(dbPath);
    legacy.exec(`
      CREATE TABLE cliq_card (message_id TEXT PRIMARY KEY, target TEXT NOT NULL, label TEXT NOT NULL, turn TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')));
      CREATE TABLE cliq_pending (message_id TEXT PRIMARY KEY, text TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
      CREATE TABLE cliq_seen (sig TEXT PRIMARY KEY, seen_at TEXT NOT NULL DEFAULT (datetime('now')));
      INSERT INTO cliq_card (message_id, target, label, turn) VALUES ('m', 'tgt', 'lbl', 'trn');
      INSERT INTO cliq_pending (message_id, text) VALUES ('m', 'waiting');
      INSERT INTO cliq_seen (sig) VALUES ('s');
    `);
    legacy.close();
    const fleet = new FleetStore(dbPath);
    stores.push(fleet);
    fleet.init();
    const store = new CliqStore(fleet.sharedDb());
    expect(store.getCliqCard("m")).toEqual({ target: "tgt", label: "lbl", turn: "trn" });
    expect(store.takeCliqPending("m")).toBe("waiting");
    expect(store.hasSeenCliqSignature("s")).toBe(true);
  });

  it("FleetStore no longer creates the tables itself", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cliq-store-"));
    dirs.push(dir);
    const dbPath = path.join(dir, "bridge.db");
    const fleet = new FleetStore(dbPath);
    stores.push(fleet);
    fleet.init();
    const names = new Database(dbPath).prepare(`SELECT name FROM sqlite_master WHERE name LIKE 'cliq_%'`).all();
    expect(names).toEqual([]);
  });
});
