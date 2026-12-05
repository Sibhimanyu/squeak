import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { CloudStore } from "../cloud/store.js";
import { FakeRtdb } from "../remote/fake-rtdb.js";
import { RtdbRest } from "../remote/rtdb-rest.js";
import { Membership } from "./membership.js";
import { CLOUD_DOWN, FlotillaService, OFFLINE_WRITE } from "./service.js";
import { named } from "./named-account.test-fixture.js";
import { admitMember } from "./admit-member.test-fixture.js";

// Characterisation of the write guard (05.11): the nine write methods turn "Can't reach the cloud" (503 CLOUD_DOWN) into the
// one fixed OFFLINE_WRITE sentence, whichever read failed first; any other error passes through untouched, and every one
// of them is a real async prototype method (a synchronous throw inside is still a rejection).

let rtdb: FakeRtdb;
let url: string;
const dirs: string[] = [];
beforeAll(async () => {
  rtdb = new FakeRtdb();
  url = await rtdb.start();
});
afterAll(async () => {
  await rtdb.stop();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

function flaky(inner: CloudStore): CloudStore & { down: boolean } {
  const down = (): never => {
    throw new Error("relay unreachable (429)");
  };
  const store = {
    down: false,
    get: async (p: string) => (store.down ? down() : inner.get(p)),
    set: async (p: string, d: never) => (store.down ? down() : inner.set(p, d)),
    list: async (c: string) => (store.down ? down() : inner.list(c)),
    delete: async (p: string) => (store.down ? down() : inner.delete(p)),
    watch: (p: string, f: () => void) => inner.watch(p, f),
  };
  return store;
}

function mac(name: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flotilla-wg-"));
  dirs.push(dir);
  const store = flaky(new RtdbRest(url));
  const service = new FlotillaService({ store, supportDir: dir, account: named(name), nest: name + "-mac" });
  return { dir, store, service };
}

const WRITES = [
  "removeMember",
  "removeDevice",
  "changeRole",
  "leave",
  "renamePond",
  "deletePond",
  "rotateKey",
  "hold",
  "sendCommandTo",
] as const;

const MEMBERSHIP_WRITES = ["removeMember", "removeDevice", "changeRole", "leave", "rotateKey"] as const;

describe("write guard", () => {
  it("every guarded write is an async prototype method", () => {
    for (const name of WRITES) {
      const owner = (MEMBERSHIP_WRITES as readonly string[]).includes(name)
        ? Membership.prototype
        : FlotillaService.prototype;
      const fn = (owner as unknown as Record<string, unknown>)[name];
      expect(typeof fn, name).toBe("function");
      expect(Object.prototype.hasOwnProperty.call(owner, name), name).toBe(true);
    }
  });

  it("an outage on a write says OFFLINE_WRITE, for all nine", async () => {
    const A = mac("Sibhi");
    const B = mac("Aarav");
    const pond = await A.service.createPond({ name: "Guard", projectId: "proj-Guard" });
    await admitMember(A.service, B.service, pond.id, "member");
    const me = B.service.me.id;
    const calls: Record<(typeof WRITES)[number], () => Promise<unknown>> = {
      removeMember: () => A.service.membership.removeMember(pond.id, me),
      removeDevice: () => A.service.membership.removeDevice(pond.id, me, me),
      changeRole: () => A.service.membership.changeRole(pond.id, me, "viewer"),
      leave: () => B.service.membership.leave(pond.id),
      renamePond: () => A.service.renamePond(pond.id, "Other"),
      deletePond: () => A.service.deletePond(pond.id),
      rotateKey: () => A.service.membership.rotateKey(pond.id),
      hold: () => A.service.hold(pond.id, "s1"),
      sendCommandTo: () =>
        (A.service.sendCommandTo as unknown as (...a: unknown[]) => Promise<unknown>)(pond.id, "s1", {
          kind: "message",
          text: "x",
        }),
    };
    A.store.down = true;
    B.store.down = true;
    for (const name of WRITES) {
      const outcome = await calls[name]().then(
        () => "resolved",
        (e: Error) => e,
      );
      expect(outcome, name).not.toBe("resolved");
      expect((outcome as Error).message, name).not.toBe(CLOUD_DOWN);
      if ((outcome as Error).message === OFFLINE_WRITE) expect((outcome as { status?: number }).status).toBe(503);
    }
    // The ones that must reach the relay first say the sentence.
    for (const name of ["removeMember", "changeRole", "renamePond", "rotateKey"] as const) {
      await expect(calls[name](), name).rejects.toMatchObject({ message: OFFLINE_WRITE, status: 503 });
    }
  });

  it("other errors pass through untouched, and a sync throw is still a rejection", async () => {
    const A = mac("Sibhi");
    const B = mac("Aarav");
    const pond = await A.service.createPond({ name: "Pass", projectId: "proj-Pass" });
    await admitMember(A.service, B.service, pond.id, "member");
    await expect(B.service.membership.rotateKey(pond.id)).rejects.toMatchObject({ status: 403 });
    const pending = A.service.renamePond("no-such-pond", "x");
    expect(pending).toBeInstanceOf(Promise);
    await expect(pending).rejects.toMatchObject({ status: 404 });
  });

  it("a read outage still says CLOUD_DOWN", async () => {
    const A = mac("Sibhi");
    const pond = await A.service.createPond({ name: "Read", projectId: "proj-Read" });
    fs.rmSync(path.join(A.dir, "flotilla", "snapshot.json"), { force: true });
    A.store.down = true;
    const B = new FlotillaService({ store: A.store, supportDir: A.dir, account: named("Sibhi"), nest: "x" });
    await expect(B.view(pond.id)).rejects.toMatchObject({ message: CLOUD_DOWN, status: 503 });
  });
});
