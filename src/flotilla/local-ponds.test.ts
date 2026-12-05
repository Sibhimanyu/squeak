import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import type { CloudStore } from "../cloud/store.js";
import type { ChannelDoc } from "../cloud/store.js";
import { flotillaEnabled } from "./index.js";
import { FlotillaService } from "./service.js";
import { named } from "./named-account.test-fixture.js";

const LOCATION = { provider: "firebase" as const, databaseUrl: "https://squeak-test-default-rtdb.firebaseio.com" };

/** An in-memory store that counts every call and can be told to fail writes. */
function countingStore() {
  const docs = new Map<string, ChannelDoc>();
  const state = { calls: 0, failWrites: false };
  const store: CloudStore = {
    get: async (p) => (state.calls++, docs.get(p) ?? null),
    set: async (p, doc) => {
      state.calls++;
      if (state.failWrites) throw new Error("offline");
      docs.set(p, doc);
    },
    list: async (c) => (
      state.calls++,
      [...docs].filter(([k]) => k.startsWith(`${c}/`)).map(([k, doc]) => ({ id: k.slice(c.length + 1), doc }))
    ),
    delete: async (p) => void (state.calls++, docs.delete(p)),
    watch: () => () => undefined,
  };
  return { store, state, docs };
}

function make(cloud: boolean) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "local-ponds-"));
  const counting = countingStore();
  const service = new FlotillaService({
    store: cloud ? counting.store : null,
    supportDir: dir,
    account: named("Me"),
    nest: "mac",
    ...(cloud ? { location: LOCATION } : {}),
  });
  return { service, ...counting, dir };
}

describe("ponds are on for everyone", () => {
  it("is on unless SQUEAK_FLOTILLA=off", () => {
    expect(flotillaEnabled({})).toBe(true);
    expect(flotillaEnabled({ SQUEAK_FLOTILLA: "on" })).toBe(true);
    expect(flotillaEnabled({ SQUEAK_FLOTILLA: "off" })).toBe(false);
  });
});

describe("local ponds", () => {
  it("work with no cloud and make no network call", async () => {
    const { service, state } = make(false);
    const made = service.ensureLocalPond({ name: "Alpha", projectId: "p1" });
    expect(made.local).toBe(true);
    const list = await service.list();
    expect(list.map((p) => [p.name, p.local, p.memberCount])).toEqual([["Alpha", true, 1]]);
    const view = await service.view(made.id);
    expect(view.members).toHaveLength(1);
    expect(view.cloud).toBe(false);
    service.start();
    service.watch(made.id);
    service.stop();
    expect(state.calls).toBe(0);
    expect(service.ownThreads()).toEqual([]);
    expect(service.pondIds()).toEqual([]);
  });

  it("publish nothing until the first invite", async () => {
    const { service, state, docs } = make(true);
    service.ensureLocalPond({ name: "Alpha", projectId: "p1" });
    await service.list();
    expect(state.calls).toBe(0);
    expect(docs.size).toBe(0);
  });

  it("list a project once: no duplicate for a local, a published or a name-matched pond", async () => {
    const { service } = make(true);
    const a = service.ensureLocalPond({ name: "Alpha", projectId: "p1" });
    expect(service.ensureLocalPond({ name: "Alpha", projectId: "p1" }).id).toBe(a.id);
    const published = await service.createPond({ name: "Beta", projectId: "p2" });
    expect(service.ensureLocalPond({ name: "Beta", projectId: "p2" }).id).toBe(published.id);
    expect(service.hasPondForProject({ projectId: "p2" })).toBe(true);
    // A name alone never finds or makes a pond.
    expect(() => service.ensureLocalPond({ name: "Conductor thing" })).toThrow(/project/);
    expect(service.hasPondForProject({})).toBe(false);
    expect(() => service.ensureLocalPond({ name: "Alpha", projectId: "p1" })).not.toThrow();
    await expect(service.createPond({ name: "Beta again", projectId: "p2" })).rejects.toThrow(/already has a pond/);
    expect((await service.list()).map((p) => p.name).sort()).toEqual(["Alpha", "Beta"]);
  });

  it("leave ponds that are already published exactly as they are", async () => {
    const { service } = make(true);
    const published = await service.createPond({ name: "Beta", projectId: "p2" });
    const list = await service.list();
    expect(list[0]!.id).toBe(published.id);
    expect(list[0]!.local).toBeUndefined();
  });
});

describe("the first invite publishes", () => {
  it("publishes once, then invites; a second invite does not publish again", async () => {
    const { service, docs, state } = make(true);
    const made = service.ensureLocalPond({ name: "Alpha", projectId: "p1", gitRemote: "https://x/y" });
    await service.invites.prepareFirstInvite(made.id);
    const paths = [...docs.keys()];
    expect(paths.some((p) => p.endsWith("/pond/meta"))).toBe(true);
    expect(paths.some((p) => p.includes("/members/"))).toBe(true);
    const writes = docs.size;
    await service.invites.prepareFirstInvite(made.id);
    expect(docs.size).toBe(writes);
    expect((await service.list())[0]!.local).toBeUndefined();
    expect((await service.list()).length).toBe(1);
    expect(state.calls).toBeGreaterThan(0);
  });

  it("a double click makes one pond and one publish", async () => {
    const { service, docs } = make(true);
    const made = service.ensureLocalPond({ name: "Alpha", projectId: "p1" });
    await Promise.all([service.invites.prepareFirstInvite(made.id), service.invites.prepareFirstInvite(made.id)]);
    expect([...docs.keys()].filter((p) => p.endsWith("/pond/meta"))).toHaveLength(1);
    expect(await service.list()).toHaveLength(1);
  });

  it("a failure halfway leaves it local; the retry reuses the same pond", async () => {
    const { service, state, docs } = make(true);
    const made = service.ensureLocalPond({ name: "Alpha", projectId: "p1" });
    state.failWrites = true;
    await expect(service.invites.prepareFirstInvite(made.id)).rejects.toThrow(/try again/);
    expect((await service.list())[0]!.local).toBe(true);
    state.failWrites = false;
    await service.invites.prepareFirstInvite(made.id);
    const list = await service.list();
    expect(list).toHaveLength(1);
    expect(list[0]!.id).toBe(made.id);
    expect([...docs.keys()].filter((p) => p.endsWith("/pond/meta"))).toHaveLength(1);
  });

  it("needs a cloud: a plain sentence and nothing changes", async () => {
    const { service } = make(false);
    const made = service.ensureLocalPond({ name: "Alpha", projectId: "p1" });
    await expect(service.invites.prepareFirstInvite(made.id)).rejects.toThrow(/Connect to the relay/);
    expect((await service.list())[0]!.local).toBe(true);
  });

  it("a person's cloud-only action on a local pond is refused with a plain sentence", async () => {
    const { service } = make(true);
    const made = service.ensureLocalPond({ name: "Alpha", projectId: "p1" });
    await expect(service.membership.changeRole(made.id, "someone", "member")).rejects.toThrow(/only on this Mac/);
    await expect(service.membership.rotateKey(made.id)).rejects.toThrow(/only on this Mac/);
  });

  it("presence, sent on its own as the pond opens, is skipped quietly for a local pond", async () => {
    const { service } = make(true);
    const made = service.ensureLocalPond({ name: "Alpha", projectId: "p1" });
    await expect(service.setPresence(made.id, { viewing: "x" })).resolves.toBeUndefined();
  });
});

describe("a stored Pond's location", () => {
  const FIREBASE = { provider: "firebase", databaseUrl: "https://squeak-old-default-rtdb.firebaseio.com" };
  const RELAY = "https://squeak.development.catalystserverless.in/server/squeak_relay";
  const stored = (location: unknown, id: string) => ({
    id,
    name: id,
    status: "active",
    role: "owner",
    ownerKey: "k",
    location,
    keys: { "1": "a2V5" },
    current: 1,
    nest: "mac",
    threads: {},
  });

  it("loads whatever an old ponds.json holds: a valid location is kept, anything else reads as none", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stored-loc-"));
    fs.mkdirSync(path.join(dir, "flotilla"), { recursive: true });
    const keep = [
      FIREBASE,
      { provider: "catalyst", relayUrl: RELAY, relayKey: "k".repeat(40) },
      { provider: "catalyst", relayUrl: RELAY },
    ];
    const drop = ["https://old-db.firebaseio.com", { provider: "firestore" }, { provider: "firebase" }, 7, [], {}];
    const ponds: Record<string, unknown> = {};
    keep.forEach((l, i) => (ponds[`keep${i}`] = stored(l, `keep${i}`)));
    drop.forEach((l, i) => (ponds[`drop${i}`] = stored(l, `drop${i}`)));
    fs.writeFileSync(path.join(dir, "flotilla", "ponds.json"), JSON.stringify({ ponds }));
    const service = new FlotillaService({ store: null, supportDir: dir, account: named("Me"), nest: "mac" });
    const held = (id: string) =>
      (service as unknown as { pondsFile: { data: { ponds: Record<string, { location: unknown }> } } }).pondsFile.data
        .ponds[id]!;
    keep.forEach((l, i) => expect(held(`keep${i}`).location).toEqual(l));
    drop.forEach((_, i) => expect(held(`drop${i}`).location).toBeNull());
    expect((await service.list()).length).toBe(keep.length + drop.length);
  });
});
