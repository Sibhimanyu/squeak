import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type { CloudStore } from "../cloud/store.js";
import type { ChannelDoc } from "../cloud/store.js";
import { FlotillaService } from "./service.js";
import { allowOwnDucks } from "./own-ducks.test-fixture.js";
import { admitMember } from "./admit-member.test-fixture.js";
import { named } from "./named-account.test-fixture.js";

// The stashed own-thread mode (docs/ponds.md): these tests exercise it, so it is on here.
process.env.SQUEAK_POND_OWN_THREADS = "on";

const LOCATION = { provider: "firebase" as const, databaseUrl: "https://squeak-test-default-rtdb.firebaseio.com" };

/** One shared in-memory cloud with hooks: per-member refusals (401), outages and slowness, to act out a real relay. */
class World {
  docs = new Map<string, ChannelDoc>();
  /** Devices (by service) whose reads fail with this message. */
  failing = new Map<CloudStore, string>();
  delayMs = 0;
  clock = { t: 1_800_000_000_000 };
  dirs: string[] = [];
  storeFor(label: string): CloudStore & { label: string } {
    const run = async <T>(call: () => T): Promise<T> => {
      const failure = this.failing.get(self);
      if (failure) throw new Error(failure);
      if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
      return call();
    };
    const self: CloudStore & { label: string } = {
      label,
      get: (p) => run(() => this.docs.get(p) ?? null),
      set: (p, doc) => run(() => void this.docs.set(p, doc)),
      list: (c) =>
        run(() =>
          [...this.docs].filter(([k]) => k.startsWith(`${c}/`)).map(([k, doc]) => ({ id: k.slice(c.length + 1), doc })),
        ),
      delete: (p) => run(() => void this.docs.delete(p)),
      watch: () => () => undefined,
    };
    return self;
  }
  /** Who held a live connection last, by member id: what the relay's presence says (cloud-layer.md, "Live notices"). */
  readonly live = new Map<string, number>();
  mac(
    name: string,
    options: {
      owner?: boolean;
      budgetMs?: number;
      nest?: string | null;
      live?: () => "live" | "reconnecting" | null;
      lastPostAt?: (projectId: string, memberId: string) => number | null;
    } = {},
  ) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pond-states-"));
    this.dirs.push(dir);
    const store = this.storeFor(name);
    const service = new FlotillaService({
      store: store,
      supportDir: dir,
      account: named(name),
      nest: options.nest === undefined ? `${name}'s Mac` : options.nest,
      ...(options.owner ? { location: LOCATION } : {}),
      storeFor: () => store,
      now: () => this.clock.t,
      presenceOf: async () =>
        [...this.live].map(([memberId, at]) => ({ memberId, online: this.clock.t - at < 4 * 60_000, lastSeenAt: at })),
      ...(options.budgetMs ? { budgetMs: options.budgetMs } : {}),
      ...(options.live ? { liveState: options.live } : {}),
      ...(options.lastPostAt ? { lastPostAt: options.lastPostAt } : {}),
    });
    return { dir, service, store };
  }
}

const worlds: World[] = [];
afterAll(() => {
  for (const w of worlds) for (const d of w.dirs) fs.rmSync(d, { recursive: true, force: true });
});
const world = (): World => {
  const w = new World();
  worlds.push(w);
  return w;
};

/** An owner, with a member and optionally a viewer already in. */
async function flock(w: World, roles: Array<{ name: string; role: "member" | "viewer" }> = []) {
  const A = w.mac("Sibhi", { owner: true });
  const pond = await A.service.createPond({
    name: "Greenroom",
    projectId: "proj-Greenroom",
    gitRemote: "git@github.com:acme/greenroom.git",
  });
  const others = [];
  for (const { name, role } of roles) {
    const M = w.mac(name);
    await admitMember(A.service, M.service, pond.id, role);
    others.push(M);
  }
  await allowOwnDucks(A.service, pond.id, ...others.map((m) => m.service));
  return { A, pondId: pond.id, others };
}

describe("a removed member is told", () => {
  it("a removed member's hold neither crashes the pond page nor outlives them", async () => {
    const w = world();
    const { A, pondId, others } = await flock(w, [{ name: "Aarav", role: "member" }]);
    const [B] = others;
    await B!.service.hold(pondId, "q1");
    expect((await A.service.view(pondId)).holds).toEqual([
      expect.objectContaining({ requestId: "q1", heldBy: B!.service.me.id, heldByName: "Aarav" }),
    ]);
    await A.service.membership.removeMember(pondId, B!.service.me.id);
    const view = await A.service.view(pondId);
    expect(view.offline).toBeUndefined();
    expect(view.holds).toEqual([]);
    expect(w.docs.has(`channels/${pondId}/holds/q1`)).toBe(false);
  });

  it("a removed pond stays listed until Remove, and Remove forgets it", async () => {
    const w = world();
    const { A, pondId, others } = await flock(w, [{ name: "Aarav", role: "member" }]);
    const B = others[0]!;
    await A.service.membership.removeMember(pondId, B.service.me.id);
    await B.service.refresh(pondId);
    expect((await B.service.list()).map((p) => p.status)).toEqual(["removed"]);
    await B.service.forget(pondId);
    expect(await B.service.list()).toEqual([]);
    await expect(A.service.forget(pondId)).rejects.toThrow(/Leave it first/);
  });
});

describe("the relay is slow or gone", () => {
  it("an offline list serves the last good read with asOf and the sentence; writes say read-only; recovery clears it", async () => {
    const w = world();
    const { A, pondId } = await flock(w, [{ name: "Aarav", role: "member" }]);
    await A.service.view(pondId);
    await A.service.list();
    w.clock.t += 21_000; // a list reuses a pond's row for 20 s
    w.failing.set(A.store, "fetch failed");
    const [row] = await A.service.list();
    expect(row).toMatchObject({
      offline: true,
      offlineLine: expect.stringMatching(/^Can't reach Squeak's cloud\. Showing what was here at \d\d:\d\d\.$/),
    });
    expect(row!.asOf).toBeTypeOf("number");
    const stale = await A.service.view(pondId);
    expect(stale).toMatchObject({ offline: true });
    expect(stale.pond.offlineLine).toBe(row!.offlineLine);
    await expect(A.service.renamePond(pondId, "x")).rejects.toMatchObject({ status: 503 });
    // The relay is back: a write goes through with no read first.
    await expect(A.service.membership.removeMember(pondId, "none")).rejects.toThrow(/read-only/);
    // The relay is back: any write goes through at once, with no read first and no waiting for a flag to clear.
    w.failing.delete(A.store);
    await expect(A.service.membership.removeMember(pondId, "none")).rejects.toMatchObject({ status: 404 });
    await expect(A.service.ripple(pondId, "back")).resolves.toBeTypeOf("string");
  });
});

describe("the pond's people", () => {
  it("online is a heartbeat under its 4-minute life; lastSeenAt is the beat; the owner changes a role, and the member sees it", async () => {
    const w = world();
    const { A, pondId, others } = await flock(w, [{ name: "Aarav", role: "member" }]);
    const B = others[0]!;
    w.live.set(B.service.me.id, w.clock.t);
    let members = (await A.service.view(pondId)).members;
    expect(members.find((m) => m.name === "Aarav")).toMatchObject({
      online: true,
      client: "mac",
      nestName: "Aarav's Mac",
      lastSeenAt: w.clock.t,
    });
    w.clock.t += 5 * 60_000;
    members = (await A.service.view(pondId)).members;
    expect(members.find((m) => m.name === "Aarav")!.online).toBe(false);
    expect(members.find((m) => m.you)!.online).toBe(true);
    await A.service.membership.changeRole(pondId, B.service.me.id, "viewer");
    await B.service.refresh(pondId);
    expect((await B.service.view(pondId)).me.role).toBe("viewer");
    await expect(B.service.membership.changeRole(pondId, A.service.me.id, "member")).rejects.toThrow(/Only an owner/);
    await expect(A.service.membership.changeRole(pondId, A.service.me.id, "viewer")).rejects.toThrow(
      /can't be changed/,
    );
    expect((await A.service.view(pondId)).ripples[0]).toMatchObject({
      text: "made Aarav a viewer",
      actorName: "Sibhi",
    });
  });

  it("deleting the pond ends it for everyone and clears the cloud", async () => {
    const w = world();
    const { A, pondId, others } = await flock(w, [{ name: "Aarav", role: "member" }]);
    await A.service.deletePond(pondId);
    expect(await A.service.list()).toEqual([]);
    expect([...w.docs.keys()].filter((k) => k.startsWith(`channels/${pondId}/`))).toEqual([]);
    await others[0]!.service.refresh(pondId);
    expect((await others[0]!.service.list())[0]).toMatchObject({ status: "removed" });
    await expect(others[0]!.service.deletePond(pondId)).rejects.toThrow();
  });
});

describe("threads and messages", () => {
  it("a hold lapses 2 minutes after its last renewal, names its holder, and a viewer cannot take one", async () => {
    const w = world();
    const { A, pondId, others } = await flock(w, [
      { name: "Aarav", role: "member" },
      { name: "Veena", role: "viewer" },
    ]);
    const [B, V] = others;
    expect(await B!.service.hold(pondId, "q1")).toEqual({ ok: true, heldBy: "Aarav" });
    expect(await A.service.hold(pondId, "q1")).toEqual({ ok: false, heldBy: "Aarav" });
    w.clock.t += 119_000;
    expect((await A.service.view(pondId)).holds).toHaveLength(1);
    w.clock.t += 2_000;
    expect((await A.service.view(pondId)).holds).toHaveLength(0);
    expect(await A.service.hold(pondId, "q1")).toEqual({ ok: true, heldBy: "Sibhi" });
    await expect(V!.service.hold(pondId, "q1")).rejects.toThrow("Viewers can read but not send.");
  });
});

describe("one connection state (#130)", () => {
  it("a Member sees Live, then Reconnecting while the stream is down, then the Owner's Mac offline once it is back", async () => {
    const w = world();
    let stream: "live" | "reconnecting" | null = "live";
    const A = w.mac("Sibhi", { owner: true });
    const pond = await A.service.createPond({ name: "Greenroom", projectId: "proj-Greenroom" });
    const B = w.mac("Aarav", { live: () => stream });
    await admitMember(A.service, B.service, pond.id, "member");
    w.live.set(A.service.me.id, w.clock.t); // the Owner's Mac holds a live connection (#121)
    expect((await B.service.view(pond.id)).pond.connection).toEqual({ state: "live", line: "Live" });
    expect((await B.service.list())[0]!.connection?.state).toBe("live");

    stream = "reconnecting";
    B.service.connectionChanged();
    const view = await B.service.view(pond.id);
    expect(view.connection).toEqual({ state: "reconnecting", line: "Reconnecting\u2026" });
    const rows = await B.service.list();
    expect(rows[0]!.connection?.state).toBe("reconnecting");
    expect(B.service.overallConnection(rows).state).toBe("reconnecting");

    // The Owner's Mac stops (its presence lapses): after the stream is back, the word is the Owner's Mac offline.
    stream = "live";
    w.clock.t += 10 * 60_000;
    B.service.connectionChanged();
    const away = await B.service.view(pond.id);
    expect(away.pond.connection).toEqual({
      state: "owner-offline",
      line: "Sibhi\u2019s Mac offline",
      waiting: "Sibhi will see this when their Mac is back",
    });
    expect(B.service.overallConnection(await B.service.list()).state).toBe("owner-offline");
  });
});

describe("an offline member's last active", () => {
  it("falls back to their last Room post, and a live beat later than the post wins", async () => {
    const w = world();
    const posts = new Map<string, number>();
    const A = w.mac("Sibhi", {
      owner: true,
      lastPostAt: (projectId, memberId) => (projectId === "proj-Greenroom" ? (posts.get(memberId) ?? null) : null),
    });
    const pond = await A.service.createPond({ name: "Greenroom", projectId: "proj-Greenroom" });
    const B = w.mac("Aarav");
    await admitMember(A.service, B.service, pond.id, "member");
    const aarav = async () => (await A.service.view(pond.id)).members.find((m) => m.id === B.service.me.id)!;
    // Nothing says when they were here: absent, never a guess.
    expect(await aarav()).not.toHaveProperty("lastSeenAt");
    posts.set(B.service.me.id, 1_700_000_000_000);
    expect(await aarav()).toMatchObject({ online: false, lastSeenAt: 1_700_000_000_000 });
    // A live heartbeat newer than the post shows instead.
    w.live.set(B.service.me.id, w.clock.t - 10 * 60_000);
    expect(await aarav()).toMatchObject({ online: false, lastSeenAt: w.clock.t - 10 * 60_000 });
  });
});
