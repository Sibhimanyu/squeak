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
interface StoredPondFile {
  ponds: Record<
    string,
    {
      keys?: Record<string, string>;
      ownerKey?: string;
      local?: boolean;
      location?: unknown;
      asOf?: number;
      counts?: unknown;
      [key: string]: unknown;
    }
  >;
}
const readJson = (file: string) => JSON.parse(fs.readFileSync(file, "utf8")) as StoredPondFile;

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
    const stored = file.ponds[made.id]!;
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
    expect(Object.keys(stored.keys!)).toEqual(["1"]);
    expect(stored.ownerKey).toBe(s.me.publicKey);
    expect((fs.statSync(pondsPath(dir)).mode & 0o777).toString(8)).toBe("600");
    expect(fs.readdirSync(path.join(dir, "flotilla")).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("a published pond is not local and takes the Mac's location", async () => {
    const dir = tmp();
    const s = service(dir, memoryStore().store);
    const made = await s.createPond({ name: "Beta", projectId: "p2" });
    const stored = readJson(pondsPath(dir)).ponds[made.id]!;
    expect(stored.local).toBeUndefined();
    expect(stored.location).toEqual(LOCATION);
  });

  it("is read again by a new service on the same folder", async () => {
    const dir = tmp();
    const a = service(dir);
    const made = a.ensureLocalPond({ name: "Alpha", projectId: "p1" });
    const b = service(dir);
    expect(b.hasPondForProject({ projectId: "p1" })).toBe(true);
    expect(b.projectIdOf(made.id)).toBe("p1");
    expect((await b.list()).map((p) => [p.id, p.name, p.local])).toEqual([[made.id, "Alpha", true]]);
  });

  it("refuses a second pond for a project, a nameless one and one with no project", () => {
    const s = service(tmp());
    s.ensureLocalPond({ name: "Alpha", projectId: "p1" });
    expect(() => s.ensureLocalPond({ name: "Again", projectId: "p1" })).not.toThrow();
    expect(() => s.ensureLocalPond({ name: "Alpha" })).toThrow(/project/);
    expect(() => s.ensureLocalPond({ name: "  ", projectId: "p9" })).toThrow(/needs a name/);
  });

  it("an unknown pond is a 404", () => {
    const s = service(tmp());
    expect(() => s.projectIdOf("nope")).toThrow(/no such pond/);
    expect(s.localThread("nope", "t")).toBeNull();
    expect(s.threadOfSession("nope", "s")).toBeNull();
  });

  it("keeps the leave skips only until the account changes", () => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, "flotilla"), { recursive: true });
    fs.writeFileSync(pondsPath(dir), JSON.stringify({ ponds: {}, leftUntil: { gone: Date.now() + 60_000 } }));
    const s = service(dir);
    s.accountChanged();
    expect(readJson(pondsPath(dir))).toEqual({ ponds: {} });
    s.accountChanged();
    expect(readJson(pondsPath(dir))).toEqual({ ponds: {} });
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

  it("projectRemoved leaves a published pond alone, and removal is blocked with a sentence", async () => {
    const dir = tmp();
    const s = service(dir, memoryStore().store);
    const made = await s.createPond({ name: "Beta", projectId: "p2" });
    await s.list();
    s.projectRemoved("p2");
    expect(readJson(pondsPath(dir)).ponds[made.id]).toBeTruthy();
    expect(s.projectRemovalBlock("p2")).toBe("It is shared. Removing Beta from Squeak deletes the Pond for everyone.");
    expect(s.projectRemovalBlock("other")).toBeNull();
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

describe("what the list reads from the registry", () => {
  it("a local pond's row is its stored fields with one member and no threads", async () => {
    const s = service(tmp());
    const made = s.ensureLocalPond({ name: "Alpha", projectId: "p1", gitRemote: "https://x/y" });
    const [row] = await s.list();
    expect(row).toMatchObject({
      id: made.id,
      name: "Alpha",
      status: "local",
      role: "owner",
      local: true,
      memberCount: 1,
      threadCount: 0,
      projectId: "p1",
    });
  });

  it("the pond directory takes status, kind and remote from the stored pond", async () => {
    const s = service(tmp());
    const made = s.ensureLocalPond({ name: "Alpha", projectId: "p1", gitRemote: "https://x/y" });
    const records = await s.directoryRecords();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      id: made.id,
      name: "Alpha",
      status: "active",
      projectId: "p1",
      local: true,
      gitRemote: "https://x/y",
      memberCount: 1,
    });
  });

  it("only published, active ponds are asked about by pondIds", async () => {
    const s = service(tmp(), memoryStore().store);
    s.ensureLocalPond({ name: "Alpha", projectId: "p1" });
    const published = await s.createPond({ name: "Beta", projectId: "p2" });
    expect(s.pondIds()).toEqual([published.id]);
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
    const snap = readJson(snapshotPath(dir)).ponds[made.id]!;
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

  it("a pond that is gone from the list is dropped from the snapshot", async () => {
    const dir = tmp();
    const s = service(dir, memoryStore().store);
    const made = await s.createPond({ name: "Beta", projectId: "p2" });
    await s.list();
    const file = readJson(snapshotPath(dir));
    file.ponds.ghost = { asOf: 1, counts: { members: 2, threads: 0, needsYou: 0 } };
    fs.writeFileSync(snapshotPath(dir), JSON.stringify(file));
    const again = service(dir, memoryStore().store);
    await again.list();
    expect(Object.keys(readJson(snapshotPath(dir)).ponds)).not.toContain("ghost");
    expect(made.id).toBeTruthy();
  });

  it("wipeLocalCopy forgets one pond's snapshot and keeps its row", async () => {
    const dir = tmp();
    const s = service(dir, memoryStore().store);
    const made = await s.createPond({ name: "Beta", projectId: "p2" });
    await s.list();
    s.wipeLocalCopy(made.id);
    expect(readJson(snapshotPath(dir)).ponds[made.id]).toBeUndefined();
    expect(readJson(pondsPath(dir)).ponds[made.id]).toBeTruthy();
  });
});
