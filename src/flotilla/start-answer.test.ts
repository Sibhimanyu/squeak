import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { FakeRtdb } from "../remote/fake-rtdb.js";
import { RtdbRest } from "../remote/rtdb-rest.js";
import { START_FROM_ROOM, VIEWERS_CANT_START } from "../shared/pond-policy.js";
import { allowOwnDucks } from "./own-ducks.test-fixture.js";
import { admitMember } from "./admit-member.test-fixture.js";
import { named } from "./named-account.test-fixture.js";
import { FlotillaService } from "./service.js";
import { ASK_OWNERS_MAC } from "./sentences.js";
import type { CommandDoc, Role } from "./types.js";

// The one start answer (02.3b): the start queue, the command refusal and assertCanStart all agree with
// `FlotillaService.startAnswer` for Owner / Member / Viewer x policy x local / flag.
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
afterEach(() => {
  delete process.env.SQUEAK_POND_OWN_THREADS;
});

function mac(name: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flotilla-"));
  dirs.push(dir);
  return new FlotillaService({ store: new RtdbRest(url), supportDir: dir, account: named(name), nest: name + "-mac" });
}

interface Inside {
  threadHub: { commandRefusal(kind: string, reason: string): string };
  pond(id: string): { requests?: Array<{ state: string }> };
  identity: { id: string };
}
const inside = (s: FlotillaService): Inside => s as unknown as Inside;

const cmd = (n: number): CommandDoc => ({
  id: `c${n}`,
  kind: "start",
  threadId: "",
  issuedAt: 0,
  expiresAt: 0,
  nonce: "n" + n,
  text: "build it",
  agent: "claude",
  model: "m",
  requestId: `r${n}`,
});

const POLICIES = ["room", "members"] as const;
const ROLES: Role[] = ["owner", "member", "viewer"];

const expectedWhere = (role: Role, startDucks: (typeof POLICIES)[number]) =>
  role === "viewer" ? "refuse" : role === "owner" ? "owner" : startDucks === "room" ? "refuse" : "owner";

describe("one start answer", () => {
  for (const startDucks of POLICIES) {
    for (const role of ROLES) {
      it(`the Owner's Mac holding a request from a ${role} under ${startDucks}: queue and refusal follow the answer`, async () => {
        const A = mac("Sibhi");
        const created = await A.createPond({ name: "Site", projectId: "p1", gitRemote: "git@github.com:a/s.git" });
        await A.setPolicy(created.id, { startDucks });
        const from = { id: `person-${role}`, name: "Aarav", role };
        const answer = A.startAnswer(created.id, from, { ask: true });
        expect(answer.where).toBe(expectedWhere(role, startDucks));
        const attempt = A.receiveStart(created.id, from, cmd(1));
        if (answer.where === "refuse") {
          await expect(attempt).rejects.toThrow(answer.reason!);
          if (role === "viewer") expect(answer.reason).toBe(VIEWERS_CANT_START);
          // The refusal sentence for a command: the Room's own, else the Viewers'.
          expect(inside(A).threadHub.commandRefusal("start", answer.reason!)).toBe(
            answer.reason === START_FROM_ROOM ? START_FROM_ROOM : VIEWERS_CANT_START,
          );
        } else {
          await attempt;
          // `owner` is never held: it starts at once.
          expect(
            inside(A)
              .pond(created.id)
              .requests?.filter((r) => r.state === "open").length ?? 0,
          ).toBe(0);
        }
      });
    }
  }

  it("D3: a queued start the policy refuses never takes one of the hourly slots", async () => {
    const A = mac("Sibhi");
    const created = await A.createPond({ name: "Site", projectId: "p1", gitRemote: "git@github.com:a/s.git" });
    const started: string[] = [];
    A.setOwnerStarter(async (_p, r) => void started.push(r.memberId));
    const from = { id: "person-member", name: "Aarav", role: "member" as const };
    const ask = (key: string) =>
      A.applyMemberAct(created.id, from, {
        key,
        start: { requestId: `r-${key}`, text: "go", agent: "claude", model: "m" },
      } as never);
    // Refused under Room-first, far more often than the hourly limit (10): nothing starts, nothing is counted.
    await A.setPolicy(created.id, { startDucks: "room" });
    for (let i = 0; i < 15; i++) await ask(`refused-${i}`);
    expect(started).toEqual([]);
    // Once the policy lets them, the whole hourly allowance is still there.
    await A.setPolicy(created.id, { startDucks: "members" });
    for (let i = 0; i < 10; i++) await ask(`ok-${i}`);
    expect(started).toHaveLength(10);
    await ask("one-too-many");
    expect(started).toHaveLength(10);
  });

  it("D4: a queued start from a Viewer is dropped silently: no slot, no Duck, no request", async () => {
    const A = mac("Sibhi");
    const created = await A.createPond({ name: "Site", projectId: "p1", gitRemote: "git@github.com:a/s.git" });
    await A.setPolicy(created.id, { startDucks: "members" });
    const started: string[] = [];
    A.setOwnerStarter(async (_p, r) => void started.push(r.memberId));
    const viewer = { id: "person-viewer", name: "Vi", role: "viewer" as const };
    for (let i = 0; i < 12; i++)
      await expect(
        A.applyMemberAct(created.id, viewer, {
          key: `v-${i}`,
          start: { requestId: `r${i}`, text: "go", agent: "claude", model: "m" },
        } as never),
      ).resolves.toBeUndefined();
    expect(started).toEqual([]);
    expect(inside(A).pond(created.id).requests ?? []).toEqual([]);
  });

  describe("D4: a Viewer is told VIEWERS_CANT_START on every start path", () => {
    async function viewerPond() {
      const A = mac("Sibhi");
      const B = mac("Aarav");
      const created = await A.createPond({ name: "Site", projectId: "p1", gitRemote: "git@github.com:a/s.git" });
      await admitMember(A, B, created.id, "member");
      await A.membership.changeRole(created.id, B.me.id, "viewer");
      await B.refresh(created.id);
      return { A, B, id: created.id };
    }

    it("asking the Owner for a Duck (request and ask) says the Viewers' sentence", async () => {
      const { B, id } = await viewerPond();
      await expect(B.requestStart(id, { text: "go", agent: "claude", model: "m" })).rejects.toMatchObject({
        status: 403,
        message: VIEWERS_CANT_START,
      });
      await expect(
        B.askOwner(id, { action: "start-duck", text: "go", agent: "claude", model: "m" }),
      ).rejects.toMatchObject({ status: 403, message: VIEWERS_CANT_START });
    });

    it("the replay of an allowed request keeps its 409 and says the Viewers' sentence for a Viewer", async () => {
      const { A, B, id } = await viewerPond();
      const held = {
        key: "req-viewer-0001",
        requestId: "req-viewer-0001",
        memberId: B.me.id,
        name: "Aarav",
        action: "start-duck",
        agent: "claude",
        model: "m",
        text: "go",
        at: Date.now(),
        state: "allowed",
      };
      inside(A).pond(id).requests = [held] as never;
      await expect(A.replayRequest(id, held.key)).rejects.toMatchObject({ status: 409, message: VIEWERS_CANT_START });
      // Someone no longer in the Pond at all keeps the older sentence.
      inside(A).pond(id).requests = [{ ...held, key: "req-gone-0001", memberId: "nobody" }] as never;
      await expect(A.replayRequest(id, "req-gone-0001")).rejects.toMatchObject({
        status: 409,
        message: expect.stringContaining("no longer a member"),
      });
    });

    it("the command path says it too, and a queued start from a Viewer is dropped without an answer", async () => {
      const { A, B, id } = await viewerPond();
      const from = { id: B.me.id, name: "Aarav", role: "viewer" as const };
      expect(A.startAnswer(id, from, { ask: true })).toMatchObject({ where: "refuse", reason: VIEWERS_CANT_START });
      expect(inside(A).threadHub.commandRefusal("start", A.startAnswer(id, from, { ask: true }).reason!)).toBe(
        VIEWERS_CANT_START,
      );
    });
  });

  it("the Owner's own device starts at once only when the answer is this-mac", async () => {
    const A = mac("Sibhi");
    const created = await A.createPond({ name: "Site", projectId: "p1", gitRemote: "git@github.com:a/s.git" });
    const started: string[] = [];
    A.setOwnerStarter(async (_p, r) => void started.push(r.memberId));
    expect(A.startAnswer(created.id).where).toBe("this-mac");
    const id = inside(A).identity.id;
    await A.applyMemberAct(
      created.id,
      { id, name: "Me", role: "owner" },
      { start: { requestId: "r1", text: "go", agent: "claude", model: "m" } },
    );
    expect(started).toEqual([id]);
  });

  it("D1: assertCanStart accepts exactly runsOn here; a Duck for the Owner's Mac says to ask for it", async () => {
    const A = mac("Sibhi");
    const B = mac("Aarav");
    const created = await A.createPond({ name: "Site", projectId: "p1", gitRemote: "git@github.com:a/s.git" });
    await admitMember(A, B, created.id, "member");
    await A.setPolicy(created.id, { startDucks: "members" });
    await B.refresh(created.id);
    expect(B.startAnswer(created.id).plan).toMatchObject({ may: true, runsOn: "owner" });
    await expect(B.assertCanStart(created.id)).rejects.toMatchObject({ status: 403, message: ASK_OWNERS_MAC });
    // The same facts as the list: a project this Mac lacks, with no remote, is the plan's own refusal.
    const bare = await A.createPond({ name: "Bare", projectId: "p2" });
    const refused = A.startAnswer(bare.id, undefined, { heldHere: false });
    expect(refused.where).toBe("refuse");
    await expect(A.assertCanStart(bare.id, { heldHere: false })).rejects.toMatchObject({
      status: 409,
      message: refused.reason,
    });
    await expect(A.assertCanStart(bare.id, { heldHere: true })).resolves.toBeUndefined();
  });

  for (const flagOn of [false, true]) {
    it(`assertCanStart follows the answer: Owner, local Pond, Member with the own-Mac flag ${flagOn ? "on" : "off"}`, async () => {
      if (flagOn) process.env.SQUEAK_POND_OWN_THREADS = "on";
      const A = mac("Sibhi");
      const B = mac("Aarav");
      const created = await A.createPond({ name: "Site", projectId: "p1", gitRemote: "git@github.com:a/s.git" });
      await admitMember(A, B, created.id, "member");
      await allowOwnDucks(A, created.id, B);
      const local = A.ensureLocalPond({ name: "Mine", projectId: "p2" });
      for (const [svc, id, name] of [
        [A, created.id, "owner"],
        [A, local.id, "local"],
        [B, created.id, "member"],
      ] as const) {
        const answer = svc.startAnswer(id);
        const result = svc.assertCanStart(id);
        expect(answer.where === "this-mac", name).toBe(name !== "member" || flagOn);
        if (answer.where === "this-mac") await expect(result, name).resolves.toBeUndefined();
        else await expect(result, name).rejects.toThrow(answer.where === "refuse" ? answer.reason! : ASK_OWNERS_MAC);
      }
    });
  }
});
