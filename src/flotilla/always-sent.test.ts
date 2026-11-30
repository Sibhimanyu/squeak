import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { FakeRtdb } from "../remote/fake-rtdb.js";
import { RtdbRest } from "../remote/rtdb-rest.js";
import { admitMember } from "./admit-member.test-fixture.js";
import { named } from "./named-account.test-fixture.js";
import { FlotillaService, type PondSummary, type PondView } from "./service.js";

// Spec 02 (02.4): a Pond's row and view always carry `me.can`, `endOffer`, `statusLine` and the counts, on every path
// (live, local, and the snapshot read back when the cloud is unreachable, even one an older daemon wrote).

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

function mac(name: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flotilla-always-"));
  dirs.push(dir);
  let down = false;
  const inner = new RtdbRest(url);
  const guard = <T>(run: () => Promise<T>): Promise<T> =>
    down ? Promise.reject(new Error("relay unreachable (429)")) : run();
  const store = {
    get: (p: string) => guard(() => inner.get(p)),
    set: (p: string, d: never) => guard(() => inner.set(p, d)),
    list: (c: string) => guard(() => inner.list(c)),
    delete: (p: string) => guard(() => inner.delete(p)),
    watch: (p: string, f: () => void) => inner.watch(p, f),
  };
  const make = () => new FlotillaService({ store, supportDir: dir, account: named(name), nest: name + "-mac" });
  return { dir, service: make(), make, cut: (v: boolean) => (down = v) };
}

const complete = (pond: PondSummary): void => {
  expect(typeof pond.statusLine).toBe("string");
  expect(pond.statusLine).not.toBe("");
  expect(pond.endOffer).toMatchObject({ primary: expect.any(String) });
  for (const n of [pond.memberCount, pond.threadCount, pond.needsYou]) expect(typeof n).toBe("number");
};
const completeView = (view: PondView): void => {
  complete(view.pond);
  expect(view.me.can).toBeTypeOf("object");
  expect(Object.keys(view.me.can).length).toBeGreaterThan(0);
};

describe("every Pond view carries the five fields", () => {
  it("owner, member and viewer, live", async () => {
    const owner = mac("Sibhi");
    const pond = await owner.service.createPond({ name: "Site", projectId: "proj-Site", gitRemote: "git@x:a/b.git" });
    const member = mac("Maya");
    const viewer = mac("Vic");
    await admitMember(owner.service, member.service, pond.id, "member");
    await admitMember(owner.service, viewer.service, pond.id, "viewer");
    for (const m of [owner, member, viewer]) completeView(await m.service.view(pond.id));
    expect((await owner.service.view(pond.id)).me.can["set-policy"]).toBe(true);
    expect((await viewer.service.view(pond.id)).me.can["set-policy"]).not.toBe(true);
    for (const m of [owner, member, viewer]) for (const row of await m.service.list()) complete(row);
  });

  it("a local Pond", async () => {
    const A = mac("Sibhi");
    const pond = A.service.ensureLocalPond({ name: "Folder", projectId: "proj-Folder" });
    completeView(await A.service.view(pond.id));
    complete((await A.service.list())[0]!);
  });

  it("a snapshot written by an older daemon (no me.can) reads back with all of them when the cloud is down", async () => {
    const A = mac("Sibhi");
    const pond = await A.service.createPond({ name: "Old", projectId: "proj-Old" });
    await A.service.view(pond.id);
    const file = path.join(A.dir, "flotilla", "snapshot.json");
    const data = JSON.parse(fs.readFileSync(file, "utf8")) as {
      ponds: Record<string, { view: { me: Record<string, unknown>; pond: Record<string, unknown> } }>;
    };
    const saved = data.ponds[pond.id]!.view;
    delete saved.me["can"];
    delete saved.me["askable"];
    delete saved.pond["endOffer"];
    delete saved.pond["statusLine"];
    fs.writeFileSync(file, JSON.stringify(data));

    A.cut(true);
    const restarted = A.make();
    const view = await restarted.view(pond.id);
    expect(view.offline).toBe(true);
    completeView(view);
    expect(view.me.can["set-policy"]).toBe(true);
    for (const row of await restarted.list()) complete(row);
  });
});
