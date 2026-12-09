// Where a Pond lives (docs/ponds.md, "Where a Pond lives"): Only on this Mac, On my devices, Shared. Over the real relay code
// (the in-process double): going onto the Owner's devices lists the Pond under the account at once and shares the project's
// chats; going back refuses while anyone is in it and otherwise ends the cloud copy and keeps the same Pond id and key.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { FlotillaBridge } from "./bridge.js";
import { session } from "./journey-support.js";
import { RelayRefused } from "./relay.js";
import { RelayWorld, type RelayMac } from "./relay-world.test-fixture.js";

const sibhi = { userId: "u-sibhi", email: "sibhi@example.com", name: "Sibhi" };

let world: RelayWorld;
beforeAll(async () => {
  world = await RelayWorld.start();
});
afterAll(() => world.stop());

/** The Owner's Mac with its bridge rebuilt so a chat that starts can be announced (what ChatStarter.onCreated does). */
async function ownerMac(
  options: { autoShareDelayMs?: number } = {},
): Promise<{ mac: RelayMac; startChat: (id: string, projectId: string) => void }> {
  const mac = await world.mac(sibhi);
  world.owner.id = mac.service.me.id;
  mac.bridge.stop();
  const listeners = new Set<(id: string) => void>();
  const bridge = new FlotillaBridge(mac.service, mac.host, {
    flushMs: 60_000,
    autoShareDelayMs: options.autoShareDelayMs ?? 0,
    chatStarted: (cb) => {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
  });
  bridge.start();
  const startChat = (id: string, projectId: string): void => {
    mac.host.sessions.set(id, session(id, { title: `chat ${id}` }));
    mac.host.projects.set(id, projectId);
    for (const l of listeners) l(id);
  };
  return { mac: { ...mac, bridge }, startChat };
}

const row = async (mac: RelayMac, id: string) => (await mac.service.list()).find((p) => p.id === id)!;
const overview = async (user = sibhi) => {
  const token = await world.accountToken(user);
  const res = await world.web(token, "/account/overview");
  expect(res.status).toBe(200);
  return ((await res.json()) as { ponds: Array<{ pondId: string; name: string; deleted?: true }> }).ponds;
};
const titles = async (mac: RelayMac, id: string) => (await mac.service.threads(id)).map((t) => t.title).sort();

describe("Only on this Mac -> On my devices", () => {
  it("lists the Pond under the account at once and shares the project's open chats, one by one", async () => {
    const { mac } = await ownerMac();
    const made = mac.service.ensureLocalPond({ name: "Alpha", projectId: "proj-a" });
    expect((await row(mac, made.id)).audience).toBe("mac");
    for (const id of ["a1", "a2"]) {
      mac.host.sessions.set(id, session(id, { title: `open ${id}` }));
      mac.host.projects.set(id, "proj-a");
    }
    mac.host.sessions.set("gone", session("gone", { title: "archived", archivedAt: "2026-01-01" }));
    mac.host.projects.set("gone", "proj-a");
    mac.host.sessions.set("other", session("other", { title: "elsewhere" }));
    mac.host.projects.set("other", "proj-b");

    expect(await overview()).toEqual([]);
    const { chats } = await mac.service.shareToDevices(made.id);
    expect(chats).toEqual({ shared: 2, failed: 0 });

    expect((await row(mac, made.id)).audience).toBe("devices");
    // No wait for the half-hourly pass: the web lists it now.
    expect((await overview()).map((p) => p.pondId)).toContain(made.id);
    expect(await titles(mac, made.id)).toEqual(["open a1", "open a2"]);
  });

  it("a chat that fails is counted and never undoes the Pond", async () => {
    const { mac } = await ownerMac();
    const made = mac.service.ensureLocalPond({ name: "Beta", projectId: "proj-b2" });
    for (const id of ["b1", "b2"]) {
      mac.host.sessions.set(id, session(id, { title: id }));
      mac.host.projects.set(id, "proj-b2");
    }
    const publish = vi.spyOn(mac.service, "publishThread");
    publish.mockRejectedValueOnce(new Error("429"));
    const { chats } = await mac.service.shareToDevices(made.id);
    expect(chats).toEqual({ shared: 1, failed: 1 });
    expect((await row(mac, made.id)).audience).toBe("devices");
  });

  it("each new chat in the project is shared while it is on my devices, once, and never into another project", async () => {
    const { mac, startChat } = await ownerMac();
    const made = mac.service.ensureLocalPond({ name: "Gamma", projectId: "proj-g" });
    startChat("before", "proj-g"); // still only on this Mac: nothing is shared
    await new Promise((r) => setTimeout(r, 20));
    expect(await mac.service.ownThreadsOf(made.id)).toEqual({});

    await mac.service.shareToDevices(made.id);
    expect(await titles(mac, made.id)).toEqual(["chat before"]);

    startChat("new1", "proj-g");
    startChat("elsewhere", "proj-z");
    await vi.waitFor(async () => expect(await titles(mac, made.id)).toEqual(["chat before", "chat new1"]));
  });

  it("a chat the start route shares itself is not shared a second time", async () => {
    const { mac, startChat } = await ownerMac({ autoShareDelayMs: 80 });
    const made = mac.service.ensureLocalPond({ name: "Gamma2", projectId: "proj-g2" });
    await mac.service.shareToDevices(made.id);
    startChat("routed", "proj-g2");
    await mac.bridge.share(made.id, "routed", { mode: "own" }); // what POST /ponds/<id>/threads does right after the chat starts
    await new Promise((r) => setTimeout(r, 250));
    const mine = Object.values(mac.service.ownThreadsOf(made.id)).filter((t) => t.sessionId === "routed");
    expect(mine).toHaveLength(1);
    expect(mine[0]!.mode).toBe("own");
  });

  it("keeps sharing new chats once anyone is invited: a Shared Pond shares each Room Duck for Members to read", async () => {
    const { mac, startChat } = await ownerMac();
    const made = mac.service.ensureLocalPond({ name: "Delta", projectId: "proj-d" });
    await mac.service.shareToDevices(made.id);
    await mac.service.invites.inviteEmails(made.id, ["asha@example.com"], "member");
    expect((await row(mac, made.id)).audience).toBe("people");
    startChat("late", "proj-d");
    await vi.waitFor(async () => expect(await titles(mac, made.id)).toHaveLength(1), { timeout: 5000 });
  });
});

describe("On my devices -> Only on this Mac", () => {
  it("refuses while an invite is waiting or someone joined, with a sentence, and changes nothing", async () => {
    const { mac } = await ownerMac();
    const made = mac.service.ensureLocalPond({ name: "Epsilon", projectId: "proj-e" });
    await mac.service.shareToDevices(made.id);
    await mac.service.invites.inviteEmails(made.id, ["asha@example.com"], "member");
    expect((await row(mac, made.id)).audience).toBe("people");
    await expect(mac.service.unshare(made.id)).rejects.toMatchObject({
      status: 409,
      message: "Remove everyone from Epsilon first.",
    });
    expect((await row(mac, made.id)).local).toBeUndefined();
    expect((await overview()).map((p) => p.pondId)).toContain(made.id);

    // Withdrawn: nobody is waiting, so it reads On my devices again and can go back.
    const [invite] = (await mac.service.invites.people(made.id)).invites;
    await mac.service.invites.withdrawInvite(made.id, invite!.id);
    expect((await row(mac, made.id)).audience).toBe("devices");
    await mac.service.unshare(made.id);
    expect((await row(mac, made.id)).audience).toBe("mac");
  });

  it("share -> unshare -> share is the same Pond: same id and key, gone from the cloud between, back on the web after", async () => {
    const { mac } = await ownerMac();
    const made = mac.service.ensureLocalPond({ name: "Zeta", projectId: "proj-z2" });
    mac.host.sessions.set("z1", session("z1", { title: "first chat" }));
    mac.host.projects.set("z1", "proj-z2");
    await mac.service.shareToDevices(made.id);
    const key = (mac.service as unknown as { registry: Map<string, { keys: Record<string, string> }> }).registry.get(
      made.id,
    )!.keys["1"];
    expect((await overview()).map((p) => p.pondId)).toContain(made.id);

    await mac.service.unshare(made.id);
    const local = await row(mac, made.id);
    expect(local).toMatchObject({ id: made.id, local: true, audience: "mac", sharing: "local" });
    expect(local.ending).toBeUndefined();
    expect((await overview()).map((p) => p.pondId)).not.toContain(made.id);
    expect(
      (mac.service as unknown as { registry: Map<string, { keys: Record<string, string> }> }).registry.get(made.id)!
        .keys["1"],
    ).toBe(key);
    // The recorded thread is kept, but the Mac draws its own chats again: the Pond view lists none.
    expect(Object.keys(mac.service.ownThreadsOf(made.id))).toHaveLength(1);
    expect(local.threadCount).toBe(0);

    const again = await mac.service.shareToDevices(made.id);
    expect(again.chats.failed).toBe(0);
    const listed = await overview();
    expect(listed.filter((p) => p.pondId === made.id)).toHaveLength(1);
    expect(listed.find((p) => p.pondId === made.id)!.deleted).toBeUndefined();
    expect((await row(mac, made.id)).audience).toBe("devices");
    // The same single thread, written fresh (no second one for the same chat).
    expect(await titles(mac, made.id)).toEqual(["first chat"]);
    expect(
      (mac.service as unknown as { registry: Map<string, { keys: Record<string, string> }> }).registry.get(made.id)!
        .keys["1"],
    ).toBe(key);
  });

  it("a step the relay refuses stays on the row with its sentence and the retry finishes it", async () => {
    const { mac } = await ownerMac();
    const made = mac.service.ensureLocalPond({ name: "Eta", projectId: "proj-eta" });
    await mac.service.shareToDevices(made.id);
    vi.spyOn(mac.relay, "deletePond").mockRejectedValueOnce(new RelayRefused(503));
    await expect(mac.service.unshare(made.id)).rejects.toThrow(/couldn't end the Pond in the cloud/);
    const stuck = await row(mac, made.id);
    expect(stuck.ending).toMatchObject({ kind: "unshare", failed: expect.stringMatching(/cloud/) });
    expect(stuck.local).toBeUndefined();
    await mac.service.unshare(made.id);
    expect(await row(mac, made.id)).toMatchObject({ local: true, audience: "mac" });
    expect((await row(mac, made.id)).ending).toBeUndefined();
  });
});
