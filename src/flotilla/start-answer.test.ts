import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { FakeRtdb } from "../remote/fake-rtdb.js";
import { RtdbRest } from "../remote/rtdb-rest.js";
import { START_FROM_ROOM, VIEWERS_CANT_START } from "../shared/pond-policy.js";
import { admitMember } from "./admit-member.test-fixture.js";
import { named } from "./named-account.test-fixture.js";
import { FlotillaService, OWN_THREADS_OFF } from "./service.js";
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
  commandRefusal(kind: string, reason: string): string;
  ownerStarter: ((pondId: string, request: { memberId: string }) => Promise<void>) | null;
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

const POLICIES = ["room", "members-approval", "members"] as const;
const ROLES: Role[] = ["owner", "member", "viewer"];

const expectedWhere = (role: Role, startDucks: (typeof POLICIES)[number]) =>
  role === "viewer"
    ? "refuse"
    : role === "owner"
      ? "owner"
      : startDucks === "room"
        ? "refuse"
        : startDucks === "members-approval"
          ? "ask"
          : "owner";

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
          expect(inside(A).commandRefusal("start", answer.reason!)).toBe(
            answer.reason === START_FROM_ROOM ? START_FROM_ROOM : VIEWERS_CANT_START,
          );
        } else {
          await attempt;
          // `ask` is held for approval; `owner` is not held (it starts at once).
          expect(
            inside(A)
              .pond(created.id)
              .requests?.filter((r) => r.state === "open").length ?? 0,
          ).toBe(answer.where === "ask" ? 1 : 0);
        }
      });
    }
  }

  it("the Owner's own device starts at once only when the answer is this-mac", async () => {
    const A = mac("Sibhi");
    const created = await A.createPond({ name: "Site", projectId: "p1", gitRemote: "git@github.com:a/s.git" });
    const started: string[] = [];
    inside(A).ownerStarter = async (_p, r) => void started.push(r.memberId);
    expect(A.startAnswer(created.id).where).toBe("this-mac");
    const id = inside(A).identity.id;
    await A.applyMemberAct(
      created.id,
      { id, name: "Me", role: "owner" },
      { start: { requestId: "r1", text: "go", agent: "claude", model: "m" } },
    );
    expect(started).toEqual([id]);
  });

  for (const flagOn of [false, true]) {
    it(`assertCanStart follows the answer: Owner, local Pond, Member with the own-Mac flag ${flagOn ? "on" : "off"}`, async () => {
      if (flagOn) process.env.SQUEAK_POND_OWN_THREADS = "on";
      const A = mac("Sibhi");
      const B = mac("Aarav");
      const created = await A.createPond({ name: "Site", projectId: "p1", gitRemote: "git@github.com:a/s.git" });
      await admitMember(A, B, created.id, "member");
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
        else await expect(result, name).rejects.toThrow(OWN_THREADS_OFF);
      }
    });
  }
});
