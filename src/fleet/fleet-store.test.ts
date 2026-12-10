import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { ArchivedSessions } from "./archived-sessions.js";
import { FleetStore } from "./fleet-store.js";

const stores: FleetStore[] = [];
const dirs: string[] = [];

function makeStore(): FleetStore {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-store-"));
  dirs.push(dir);
  const store = new FleetStore(path.join(dir, "bridge.db"));
  store.init();
  stores.push(store);
  return store;
}

afterEach(() => {
  while (stores.length > 0) {
    stores.pop()?.close();
  }
  while (dirs.length > 0) {
    fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
  }
});

describe("recordState", () => {
  it("keeps the original entry time while a session stays in one state", () => {
    const store = makeStore();

    const first = store.recordState({
      sessionKey: "k",
      state: "awaiting_approval",
      lastActivityAt: "2026-09-20T12:00:00.000Z",
      observedAt: "2026-09-20T12:00:01.000Z",
    });
    const second = store.recordState({
      sessionKey: "k",
      state: "awaiting_approval",
      lastActivityAt: "2026-09-20T12:00:00.000Z",
      observedAt: "2026-09-20T12:05:00.000Z",
    });

    expect(second.changed).toBe(false);
    // Without this, "waiting 5m" would reset to "just now" on every poll.
    expect(second.stateEnteredAt).toBe(first.stateEnteredAt);
  });

  it("forgets a snooze once the session moves on", () => {
    const store = makeStore();
    store.recordState({
      sessionKey: "k",
      state: "finished",
      lastActivityAt: "2026-09-20T12:00:00.000Z",
      observedAt: "2026-09-20T12:00:00.000Z",
    });
    store.snooze("k", "2026-09-20T12:01:00.000Z");
    store.recordState({
      sessionKey: "k",
      state: "working",
      lastActivityAt: "2026-09-20T12:02:00.000Z",
      observedAt: "2026-09-20T12:02:00.000Z",
    });

    // A session you snoozed and then poked again is worth surfacing once more.
    expect(store.getReview("k")).toBeNull();
  });
});

describe("claimNotification", () => {
  it("fires once per entry into a state", () => {
    const store = makeStore();

    const first = store.claimNotification({
      sessionKey: "k",
      kind: "blocked_approval",
      stateEnteredAt: "2026-09-20T12:00:00.000Z",
      notifiedAt: "2026-09-20T12:00:01.000Z",
    });
    const repeat = store.claimNotification({
      sessionKey: "k",
      kind: "blocked_approval",
      stateEnteredAt: "2026-09-20T12:00:00.000Z",
      notifiedAt: "2026-09-20T12:00:30.000Z",
    });

    expect(first).toBe(true);
    expect(repeat).toBe(false);
  });
});

describe("prune", () => {
  it("drops sessions that have aged out and keeps the ones still observed", () => {
    const store = makeStore();
    store.recordState({
      sessionKey: "old",
      state: "idle",
      lastActivityAt: "2026-09-18T12:00:00.000Z",
      observedAt: "2026-09-18T12:00:00.000Z",
    });
    store.recordState({
      sessionKey: "fresh",
      state: "idle",
      lastActivityAt: "2026-09-20T12:00:00.000Z",
      observedAt: "2026-09-20T12:00:00.000Z",
    });

    const removed = store.pruneSnapshots(new Set(["fresh"]), "2026-09-19T12:00:00.000Z");

    expect(removed).toBe(1);
    expect(store.getSnapshot("old")).toBeNull();
    expect(store.getSnapshot("fresh")).not.toBeNull();
  });
});

describe("claimQuotaAlert", () => {
  it("fires once per reset cycle, keyed on when the window resets", () => {
    const store = makeStore();

    const first = store.claimQuotaAlert("primary", "2026-09-20T18:00:00.000Z", "2026-09-20T12:00:00.000Z");
    const repeat = store.claimQuotaAlert("primary", "2026-09-20T18:00:00.000Z", "2026-09-20T12:05:00.000Z");

    expect(first).toBe(true);
    expect(repeat).toBe(false);
  });
});

const NOW = Date.parse("2026-11-13T12:00:00.000Z");

function tmpFile(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "arch-")), "archived-sessions.json");
}

describe("ArchivedSessions", () => {
  it("archives, keeps the first time, unarchives, and survives a restart", () => {
    const file = tmpFile();
    let now = NOW;
    const store = new ArchivedSessions({ file, now: () => now });
    expect(store.archive("claude:one")).toBe(true);
    now += 5_000;
    store.archive("claude:one");
    expect(store.get("claude:one")?.archivedAt).toBe(new Date(NOW).toISOString());
    expect(new ArchivedSessions({ file }).list()).toEqual([
      { key: "claude:one", archivedAt: new Date(NOW).toISOString() },
    ]);
    store.unarchive("claude:one");
    expect(new ArchivedSessions({ file }).list()).toEqual([]);
  });
});
