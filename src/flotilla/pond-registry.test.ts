import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import type { ChannelDoc, CloudStore } from "../cloud/store.js";
import { named } from "./named-account.test-fixture.js";
import { FlotillaService } from "./service.js";

// Characterisation of the local Pond bookkeeping (ponds.json, snapshot.json) through the service's public API. It
// pinned the behaviour before the PondRegistry split (05.9) and must keep passing unchanged after it.

const LOCATION = { provider: "firebase" as const, databaseUrl: "https://squeak-test-default-rtdb.firebaseio.com" };

function memoryStore() {
  const docs = new Map<string, ChannelDoc>();
  const state = { down: false };
  const gate = () => {
    if (state.down) throw new Error("fetch failed");
  };
  const store: CloudStore = {
    get: async (p) => (gate(), docs.get(p) ?? null),
    set: async (p, doc) => (gate(), void docs.set(p, doc)),
    list: async (c) => (
      gate(),
      [...docs].filter(([k]) => k.startsWith(`${c}/`)).map(([k, doc]) => ({ id: k.slice(c.length + 1), doc }))
    ),
    delete: async (p) => (gate(), void docs.delete(p)),
    watch: () => () => undefined,
  };
  return { store, state };
}

function service(dir: string, store: CloudStore | null = null) {
  return new FlotillaService({
    store,
    supportDir: dir,
    account: named("Me"),
    nest: "mac",
    ...(store ? { location: LOCATION } : {}),
  });
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "pond-registry-"));
const pondsPath = (dir: string) => path.join(dir, "flotilla", "ponds.json");
const snapshotPath = (dir: string) => path.join(dir, "flotilla", "snapshot.json");
const readJson = (file: string) => JSON.parse(fs.readFileSync(file, "utf8")) as any; // eslint-disable-line @typescript-eslint/no-explicit-any

describe("ponds.json", () => {
  it("is not written until a pond exists, and a missing file reads as no ponds", async () => {
    const dir = tmp();
    const s = service(dir);
    expect(await s.list()).toEqual([]);
    expect(s.pondIds()).toEqual([]);
    expect(fs.existsSync(pondsPath(dir))).toBe(false);
  });

  it("a corrupt file reads as no ponds, and the next change replaces it", async () => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, "flotilla"), { recursive: true });
    fs.writeFileSync(pondsPath(dir), "{ not json");
    const s = service(dir);
    expect(await s.list()).toEqual([]);
    const made = s.ensureLocalPond({ name: "Alpha", projectId: "p1" });
    expect(Object.keys(readJson(pondsPath(dir)).ponds)).toEqual([made.id]);
  });

  it("holds a new local pond in the stored shape, saved at once, mode 0600, with no temp file left", () => {
    const dir = tmp();
    const s = service(dir);
    const made = s.ensureLocalPond({ name: "  Alpha ", projectId: "p1", gitRemote: "https://x/y" });
    const file = readJson(pondsPath(dir));
    expect(Object.keys(file)).toEqual(["ponds"]);
    const stored = file.ponds[made.id];
    expect(stored).toMatchObject({
      id: made.id,
      name: "Alpha",
      status: "active",
      role: "owner",
      location: null,
      current: 1,
      local: true,
      gitRemote: "https://x/y",
      projectId: "p1",
      threads: {},
      nonces: {},
    });
    expect(Object.keys(stored.keys)).toEqual(["1"]);
    expect(stored.ownerKey).toBe(s.me.publicKey);
    expect((fs.statSync(pondsPath(dir)).mode & 0o777).toString(8)).toBe("600");
    expect(fs.readdirSync(path.join(dir, "flotilla")).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("refuses a second pond for a project, a nameless one and one with no project", () => {
    const s = service(tmp());
    s.ensureLocalPond({ name: "Alpha", projectId: "p1" });
    expect(() => s.ensureLocalPond({ name: "Again", projectId: "p1" })).not.toThrow();
    expect(() => s.ensureLocalPond({ name: "Alpha" })).toThrow(/project/);
    expect(() => s.ensureLocalPond({ name: "  ", projectId: "p9" })).toThrow(/needs a name/);
  });
});

describe("forgetting and removing", () => {
  it("projectRemoved forgets that project's local pond, saved, and leaves others", async () => {
    const dir = tmp();
    const s = service(dir);
    const a = s.ensureLocalPond({ name: "Alpha", projectId: "p1" });
    const b = s.ensureLocalPond({ name: "Beta", projectId: "p2" });
    s.projectRemoved("p1");
    expect(Object.keys(readJson(pondsPath(dir)).ponds)).toEqual([b.id]);
    expect(s.hasPondForProject({ projectId: "p1" })).toBe(false);
    expect((await s.list()).map((p) => p.id)).toEqual([b.id]);
    expect(() => s.projectIdOf(a.id)).toThrow(/no such pond/);
  });

  it("forgetPond drops the pond and its snapshot from both files", async () => {
    const dir = tmp();
    const s = service(dir, memoryStore().store);
    const made = await s.createPond({ name: "Beta", projectId: "p2" });
    await s.list();
    expect(readJson(snapshotPath(dir)).ponds[made.id]).toBeTruthy();
    s.forgetPond(made.id);
    expect(readJson(pondsPath(dir)).ponds).toEqual({});
    expect(readJson(snapshotPath(dir)).ponds).toEqual({});
  });
});

describe("snapshot.json", () => {
  it("is the last good read: counts only, written when it changes, and the row when the cloud is down", async () => {
    const dir = tmp();
    const cloud = memoryStore();
    const a = service(dir, cloud.store);
    const made = await a.createPond({ name: "Beta", projectId: "p2" });
    const live = (await a.list())[0]!;
    expect(live.offline).toBeUndefined();
    const snap = readJson(snapshotPath(dir)).ponds[made.id];
    expect(Object.keys(snap).sort()).toEqual(["asOf", "counts"]);
    expect(snap.counts).toMatchObject({ members: 1, threads: 0 });
    expect(typeof snap.asOf).toBe("number");
    expect((fs.statSync(snapshotPath(dir)).mode & 0o777).toString(8)).toBe("600");

    const b = service(dir, cloud.store);
    cloud.state.down = true;
    const stale = (await b.list())[0]!;
    expect(stale).toMatchObject({ id: made.id, offline: true, asOf: snap.asOf, memberCount: 1 });
    expect(stale.offlineLine).toBeTruthy();
  });
});
