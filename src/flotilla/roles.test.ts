import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { FakeRtdb } from "../remote/fake-rtdb.js";
import { RtdbRest } from "../remote/rtdb-rest.js";
import { FlotillaBridge, type BridgeOptions } from "./bridge.js";
import { randomId, sealAt, signedText, signText } from "./crypto.js";
import { FakeHost, session } from "./journey-support.js";
import { admitMember } from "./admit-member.test-fixture.js";
import { named } from "./named-account.test-fixture.js";
import { FlotillaService } from "./service.js";

// Roles are Owner, Member and Viewer (docs/ponds.md, "Who can do what"); Ducks that exist before the first invite are
// Private. These are the host-level rules of issue #125.
process.env.SQUEAK_POND_OWN_THREADS = "on";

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

type Mac = ReturnType<typeof mac>;
function mac(name: string, options: BridgeOptions = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flotilla-roles-"));
  dirs.push(dir);
  const service = new FlotillaService({
    store: new RtdbRest(url),
    supportDir: dir,
    account: named(name),
    nest: name + "-mac",
  });
  const host = new FakeHost();
  const bridge = new FlotillaBridge(service, host, { flushMs: 60_000, ...options });
  bridge.start();
  return { dir, service, host, bridge };
}

async function rawCommand(who: Mac, pondId: string, body: Record<string, unknown>): Promise<void> {
  const identity = JSON.parse(fs.readFileSync(path.join(who.dir, "flotilla", "identity.json"), "utf8")).identity;
  const pond = JSON.parse(fs.readFileSync(path.join(who.dir, "flotilla", "ponds.json"), "utf8")).ponds[pondId];
  const id = randomId(12);
  const docPath = `channels/${pondId}/tcmds/${id}`;
  const now = Date.now();
  const cmd = { id, issuedAt: now, expiresAt: now + 60_000, nonce: randomId(12), ...body };
  const box = `${pond.current}.${sealAt(pond.keys[String(pond.current)], docPath, cmd)}`;
  await new RtdbRest(url).set(docPath, {
    box,
    sig: signText(identity.privateKey, signedText(docPath, box)),
    device: who.service.me.id,
    at: now,
  });
}

async function admit(A: Mac, pondId: string, who: Mac, role: "member" | "viewer"): Promise<void> {
  await admitMember(A.service, who.service, pondId, role);
  await who.service.refresh(pondId);
}

describe("Ducks that exist before a Pond's first invite start Private", () => {
  let A: Mac;
  let B: Mac;
  let pondId = "";
  let oldId = "";

  beforeAll(async () => {
    A = mac("Sibhi");
    B = mac("Aarav");
    // A pond published with nobody invited yet: the Ducks shared in it so far are the Owner's alone.
    pondId = (await A.service.createPond({ name: "Site", projectId: "p-roles" })).id;
    A.host.sessions.set("old", session("old", { title: "Old chat" }));
    oldId = (await A.bridge.share(pondId, "old")).id;
    expect(A.service.localThread(pondId, oldId)?.private).toBe(false);
  });

  it("the first invite sets them Private; a Member never reads them", async () => {
    await admit(A, pondId, B, "member");
    expect(A.service.localThread(pondId, oldId)?.private).toBe(true);
    expect((await A.service.threads(pondId)).some((t) => t.id === oldId)).toBe(true); // the Owner still sees it
    await B.service.refresh(pondId);
    expect((await B.service.threads(pondId)).map((t) => t.id)).not.toContain(oldId);
    expect(await new RtdbRest(url).list(`channels/${pondId}/threads`)).toEqual([]);
  });
});

describe("Viewer, Member and the Owner", () => {
  let A: Mac;
  let B: Mac;
  let V: Mac;
  let pondId = "";
  let threadId = "";
  let privateId = "";
  const startedChats: Array<{ projectId: string; text: string; permissionMode: string }> = [];

  beforeAll(async () => {
    let next = 0;
    let owner: Mac | null = null;
    A = mac("Sibhi2", {
      startChat: async (projectId, spec) => {
        startedChats.push({ projectId, text: spec.text, permissionMode: spec.permissionMode });
        const id = `n${++next}`;
        owner!.host.sessions.set(id, session(id, { title: "New chat" }));
        return { sessionId: id };
      },
    });
    owner = A;
    B = mac("Aarav2");
    V = mac("Vera2");
    pondId = (await A.service.createPond({ name: "P", projectId: "p-roles2" })).id;
    await admit(A, pondId, B, "member");
    await admit(A, pondId, V, "viewer");
    A.host.sessions.set("s1", session("s1"));
    A.host.sessions.set("s2", session("s2", { title: "Secret" }));
    threadId = (await A.bridge.share(pondId, "s1")).id;
    privateId = (await A.bridge.share(pondId, "s2", { private: true })).id;
    await B.service.refresh(pondId);
    await V.service.refresh(pondId);
  });

  it("a Member messages and answers, but Private Ducks are never returned to a Member or a Viewer", async () => {
    expect((await B.bridge.message(pondId, threadId, "hello")).ok).toBe(true);
    expect(await A.bridge.runCommands(pondId)).toEqual([expect.objectContaining({ ok: true, kind: "message" })]);
    for (const who of [B, V]) {
      expect((await who.service.threads(pondId)).map((t) => t.id)).toEqual([threadId]);
      expect(JSON.stringify(await who.service.view(pondId))).not.toContain("Secret");
    }
    await rawCommand(B, pondId, { kind: "message", threadId: privateId, text: "peek" });
    expect(await A.bridge.runCommands(pondId)).toEqual([
      expect.objectContaining({ ok: false, reason: "that thread is private" }),
    ]);
  });

  it("Approve starts the Duck through the normal path with the first message", async () => {
    await A.bridge.approveStart(pondId, "held1");
    expect(startedChats).toEqual([{ projectId: "p-roles2", text: "Fix the login bug", permissionMode: "default" }]);
    expect(A.host.notes).toContain("Aarav2 started this thread.");
    expect((await A.service.view(pondId)).starts).toBeUndefined();
    // Approving twice, or a request nobody made, is a plain 404.
    await expect(A.bridge.approveStart(pondId, "held1")).rejects.toThrow(/no longer waiting/);
  });

  it("approving edits and Stop are the Owner's alone, on every Duck: a Member's command for them is refused", async () => {
    const mineId = A.service.ownThreads()[0]!.threadId;
    for (const kind of ["approve", "stop"]) {
      await rawCommand(B, pondId, { kind, threadId: mineId, requestId: "x" });
    }
    expect(await A.bridge.runCommands(pondId)).toEqual([
      expect.objectContaining({ ok: false }),
      expect.objectContaining({ ok: false }),
    ]);
    expect(A.host.responded).toEqual([]);
  });
});
