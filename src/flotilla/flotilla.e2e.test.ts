import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { RtdbRest } from "../remote/rtdb-rest.js";
import { FakeRtdb } from "../remote/fake-rtdb.js";
import type { HostEvent } from "../native/host.js";
import type { MessageRow, RequestRow, Resolution, SessionRow } from "../native/types.js";
import { FlotillaBridge, type HostPort } from "./bridge.js";
import { openAt, randomId, sealAt, signedText, signText } from "./crypto.js";
import { FlotillaService } from "./service.js";
import { FlotillaError } from "./types.js";
import { allowOwnDucks } from "./own-ducks.test-fixture.js";
import { admitMember } from "./admit-member.test-fixture.js";
import { named } from "./named-account.test-fixture.js";

// The stashed own-thread mode (docs/ponds.md): these tests exercise it, so it is on here.
process.env.SQUEAK_POND_OWN_THREADS = "on";

class FakeHost extends EventEmitter implements HostPort {
  sessions = new Map<string, SessionRow>();
  messages: MessageRow[] = [];
  requests: RequestRow[] = [];
  sent: Array<{ id: string; text: string; mode: string; author?: { id: string; name: string } }> = [];
  responded: Array<{ requestId: string; resolution: Resolution }> = [];
  notes: string[] = [];
  guest = new Set<string>();
  onEvent(l: (e: HostEvent) => void) {
    this.on("event", l);
    return () => void this.off("event", l);
  }
  getSession = (id: string) => this.sessions.get(id) ?? null;
  messagesAfter = (id: string, seq: number) => this.messages.filter((m) => m.sessionId === id && m.seq > seq);
  openRequests = (id: string) => this.requests.filter((r) => r.sessionId === id && !r.resolvedAt);
  workspace = (id: string) => (id === "w1" ? { name: "ushuaia", branch: "feat/x" } : null);
  async send(id: string, text: string, o: { mode: "queue" | "steer"; author?: { id: string; name: string } }) {
    this.sent.push({ id, text, mode: o.mode, ...(o.author ? { author: o.author } : {}) });
    return { queued: false };
  }
  respond(requestId: string, resolution: Resolution) {
    this.responded.push({ requestId, resolution });
    const r = this.requests.find((x) => x.id === requestId)!;
    r.resolvedAt = "now";
    this.emit("event", { type: "request-resolved", sessionId: r.sessionId, requestId } satisfies HostEvent);
  }
  note(_id: string, text: string) {
    this.notes.push(text);
  }
  setGuestTurn(id: string, on: boolean) {
    if (on) this.guest.add(id);
    else this.guest.delete(id);
  }
  say(sessionId: string, kind: string, payload: unknown, role: "agent" | "user" = "agent") {
    const seq = this.messages.length + 1;
    const createdAt = new Date().toISOString();
    this.messages.push({ seq, sessionId, role, kind, payload, createdAt });
    this.emit("event", { type: "message", sessionId, seq, role, kind, payload, createdAt } satisfies HostEvent);
  }
  ask(sessionId: string, id: string) {
    const row: RequestRow = {
      id,
      sessionId,
      kind: "question",
      payload: {
        toolName: "AskUserQuestion",
        input: { questions: [{ question: "Which port?", options: [{ label: "3000" }, { label: "4000" }] }] },
      },
      createdAt: "now",
      resolvedAt: null,
      resolution: null,
    };
    this.requests.push(row);
    this.emit("event", { type: "request", sessionId, request: row } satisfies HostEvent);
  }
}

const session = (id: string, over: Partial<SessionRow> = {}): SessionRow => ({
  id,
  workspaceId: null,
  cwd: "/w",
  agent: "claude",
  agentSessionId: null,
  title: "Fix login",
  model: "m",
  effort: null,
  permissionMode: "default",
  status: "idle",
  createdAt: "",
  updatedAt: "",
  lastTurnEndedAt: null,
  prunedThrough: 0,
  archivedAt: null,
  ...over,
});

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
function mac(
  name: string,
  nest: string | null = name + "-mac",
  now?: () => number,
  bridgeOptions: ConstructorParameters<typeof FlotillaBridge>[2] = {},
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flotilla-"));
  dirs.push(dir);
  const service = new FlotillaService({
    store: new RtdbRest(url),
    supportDir: dir,
    account: named(name),
    nest,
    ...(now ? { now } : {}),
  });
  const host = new FakeHost();
  const bridge = new FlotillaBridge(service, host, { flushMs: 60_000, ...bridgeOptions });
  bridge.start();
  return { dir, service, host, bridge, name };
}

/** A signed command built by hand, as a hostile or buggy member would. */
async function rawCommand(
  who: Mac,
  pondId: string,
  body: Record<string, unknown>,
  opts: { tamper?: boolean; oldKey?: string } = {},
) {
  const identity = JSON.parse(fs.readFileSync(path.join(who.dir, "flotilla", "identity.json"), "utf8")).identity;
  const pond = JSON.parse(fs.readFileSync(path.join(who.dir, "flotilla", "ponds.json"), "utf8")).ponds[pondId];
  const id = randomId(12);
  const docPath = `channels/${pondId}/tcmds/${id}`;
  const now = Date.now();
  const cmd = { id, issuedAt: now, expiresAt: now + 60_000, nonce: randomId(12), ...body };
  // A removed device wipes its copy of the keys (#128); a hostile one that copied the old key first passes it as `oldKey`.
  const box = opts.oldKey
    ? `1.${sealAt(opts.oldKey, docPath, cmd)}`
    : `${pond.current}.${sealAt(pond.keys[String(pond.current)], docPath, cmd)}`;
  const doc = { box, sig: signText(identity.privateKey, signedText(docPath, box)), device: who.service.me.id, at: now };
  if (opts.tamper) doc.box = box.slice(0, -4) + (box.endsWith("AAAA") ? "BBBB" : "AAAA");
  await new RtdbRest(url).set(docPath, doc);
  return { docPath, doc };
}

describe("two Macs over one store", () => {
  let A: Mac;
  let B: Mac;
  let V: Mac;
  beforeAll(() => {
    A = mac("Sibhi");
    B = mac("Aarav");
    V = mac("Vera");
  });
  let pondId = "";
  let threadId = "";
  const SID = "s1";

  it("creates a pond and adds a member and a viewer", async () => {
    const pond = await A.service.createPond({
      name: "Website",
      projectId: "proj-Website",
      gitRemote: "git@github.com:acme/site.git",
    });
    pondId = pond.id;
    expect((await A.service.view(pondId)).members).toHaveLength(1);
    await admitMember(A.service, B.service, pondId, "member");
    await admitMember(A.service, V.service, pondId, "viewer");
    await allowOwnDucks(A.service, pondId, B.service, V.service);
    const view = await B.service.view(pondId);
    expect(view.members.map((m) => m.name).sort()).toEqual(["Aarav", "Sibhi", "Vera"]);
    expect(view.me.role).toBe("member");
    expect((await V.service.view(pondId)).me.role).toBe("viewer");
  });

  it("a member's message reaches the starter's host, attributed, and is never auto-allowed", async () => {
    expect(await B.bridge.message(pondId, threadId, "Use port 4000")).toEqual({
      ok: true,
      queued: true,
      state: "queued",
      line: "Waiting for Sibhi's Mac to pick it up.",
    });
    expect(await A.bridge.runCommands(pondId)).toEqual([expect.objectContaining({ ok: true, kind: "message" })]);
    expect(A.host.sent).toEqual([
      { id: SID, text: "Use port 4000", mode: "queue", author: { id: B.service.me.id, name: "Aarav" } },
    ]);
    expect(A.host.notes).toContain("Aarav sent the next message.");
    expect(A.host.guest.has(SID)).toBe(true);
    A.host.say(SID, "user/text", { text: "Use port 4000" }, "user");
    await A.bridge.flush();
    const events = (await V.service.readEvents(pondId, threadId, 6)).events;
    expect(events[0]).toMatchObject({ type: "user", byName: "Aarav", text: "Use port 4000" });
    // Participants: the starter and Aarav, newest activity first, on the starter's view and on a member's.
    const mine = (await A.service.threads(pondId)).find((t) => t.id === threadId)!;
    expect(mine.participants!.map((p) => p.name)).toEqual(["Aarav", "Sibhi"]);
    await new Promise((r) => setTimeout(r, 50));
    const theirs = (await V.service.threads(pondId)).find((t) => t.id === threadId)!;
    expect(theirs.participants!.map((p) => p.name)).toEqual(["Aarav", "Sibhi"]);
    expect(theirs.participants![0]).toMatchObject({ memberId: B.service.me.id });
  });

  it("a viewer cannot send, and a forged viewer command is refused by the starter", async () => {
    await expect(V.service.sendCommand(pondId, threadId, { kind: "message", text: "hi" })).rejects.toThrow(
      /read but not send/,
    );
    expect(await V.bridge.message(pondId, threadId, "hi")).toEqual({
      ok: false,
      queued: false,
      state: "refused",
      line: "Viewers can read but not send.",
    });
    await rawCommand(V, pondId, { kind: "message", threadId, text: "let me in" });
    expect(await A.bridge.runCommands(pondId)).toEqual([
      expect.objectContaining({ ok: false, reason: "Viewers can read but not send." }),
    ]);
    expect(A.host.sent).toHaveLength(1);
  });

  it("there is no approve on the wire, and a member's stop is refused (stop is the Owner's alone)", async () => {
    for (const kind of ["approve", "interrupt", "deny"]) {
      await rawCommand(B, pondId, { kind, threadId, requestId: "q1" });
      expect(await A.bridge.runCommands(pondId)).toEqual([
        expect.objectContaining({ ok: false, reason: "not a command this Mac runs" }),
      ]);
    }
    await rawCommand(B, pondId, { kind: "stop", threadId });
    expect(await A.bridge.runCommands(pondId)).toEqual([
      expect.objectContaining({ ok: false, reason: "Only the Owner can stop a duck." }),
    ]);
    expect(A.host.responded).toHaveLength(0);
    A.host.requests.push({
      id: "tool1",
      sessionId: SID,
      kind: "tool",
      payload: { toolName: "Bash", input: {} },
      createdAt: "",
      resolvedAt: null,
      resolution: null,
    });
    await rawCommand(B, pondId, { kind: "answer", threadId, requestId: "tool1", answer: "yes" });
    expect((await A.bridge.runCommands(pondId))[0]).toMatchObject({
      ok: false,
      reason: "only the starter approves an action",
    });
    expect(A.host.responded).toHaveLength(0);
    A.host.requests = A.host.requests.filter((r) => r.id !== "tool1");
  });

  it("tampered, replayed, expired and unknown-thread commands are refused", async () => {
    await rawCommand(B, pondId, { kind: "message", threadId, text: "x" }, { tamper: true });
    expect((await A.bridge.runCommands(pondId))[0]).toMatchObject({ ok: false, reason: "bad signature" });

    const good = await rawCommand(B, pondId, { kind: "message", threadId, text: "once" });
    expect((await A.bridge.runCommands(pondId))[0]).toMatchObject({ ok: true });
    await new RtdbRest(url).set(good.docPath, good.doc);
    expect((await A.bridge.runCommands(pondId))[0]).toMatchObject({ ok: false, reason: "already used" });
    expect(A.host.sent.filter((s) => s.text === "once")).toHaveLength(1);

    await rawCommand(B, pondId, { kind: "message", threadId, text: "late", expiresAt: Date.now() - 1 });
    expect((await A.bridge.runCommands(pondId))[0]).toMatchObject({ ok: false, reason: "expired" });
    await rawCommand(B, pondId, { kind: "message", threadId, text: "long", expiresAt: Date.now() + 11 * 60_000 });
    expect((await A.bridge.runCommands(pondId))[0]).toMatchObject({ ok: false, reason: "lives too long" });
    await rawCommand(B, pondId, { kind: "message", threadId: "other", text: "x" });
    expect(await A.bridge.runCommands(pondId)).toEqual([]);
    // That one is left for its starter; clear it so later passes are clean.
    for (const { id } of rtdb.tree.list(`channels/${pondId}/tcmds`)) rtdb.tree.delete(`channels/${pondId}/tcmds/${id}`);
  });

  it("removing a member rotates the key: they can read nothing new", async () => {
    const oldKey = JSON.parse(fs.readFileSync(path.join(B.dir, "flotilla", "ponds.json"), "utf8")).ponds[pondId].keys[
      "1"
    ];
    await A.service.membership.removeMember(pondId, B.service.me.id);
    A.host.sessions.set("s2", session("s2", { title: "After removal" }));
    const t2 = await A.bridge.share(pondId, "s2");
    await A.bridge.flush();
    await B.service.refresh(pondId);
    expect((await B.service.view(pondId)).pond).toMatchObject({
      status: "removed",
      statusLine: "You were removed from Website.",
    });
    const doc = rtdb.tree.get(`channels/${pondId}/threads/${t2.id}`)!;
    expect(doc.box.startsWith("2.")).toBe(true);
    expect(() => openAt(oldKey, `channels/${pondId}/threads/${t2.id}`, doc.box.slice(2))).toThrow();
    await V.service.refresh(pondId);
    expect((await V.service.threads(pondId)).map((t) => t.title)).toContain("After removal");
    // Their keys document is now a note sealed to their key: it says "removed" and carries no key.
    expect(rtdb.tree.get(`channels/${pondId}/keys/${B.service.me.id}`)).toMatchObject({ device: A.service.me.id });
    await rawCommand(B, pondId, { kind: "message", threadId: t2.id, text: "still here?" }, { oldKey });
    expect((await A.bridge.runCommands(pondId))[0]).toMatchObject({ ok: false });
  });

  it("archiving a shared chat stops sharing it: the thread leaves the pond", async () => {
    A.host.sessions.set("sa", session("sa", { title: "Soon archived" }));
    const t = await A.bridge.share(pondId, "sa");
    await A.bridge.flush();
    expect((await A.service.threads(pondId)).some((x) => x.id === t.id)).toBe(true);
    A.host.emit("event", {
      type: "archived",
      sessionId: "sa",
      archived: true,
      archivedAt: "2026-11-13T10:00:00.000Z",
    } satisfies HostEvent);
    for (let i = 0; i < 40 && A.service.localThread(pondId, t.id)?.private !== true; i++)
      await new Promise((r) => setTimeout(r, 25));
    expect(A.service.localThread(pondId, t.id)?.private).toBe(true);
    expect(rtdb.tree.list(`channels/${pondId}/threads`).some((d: { id: string }) => d.id === t.id)).toBe(false);
  });
});

describe("members with no Nest and the wire", () => {
  it("a member with no Nest sees and messages, but cannot start a thread", async () => {
    const A = mac("Owner2");
    const W = mac("Web", null);
    const pond = await A.service.createPond({
      name: "Docs",
      projectId: "proj-Docs",
      gitRemote: "git@github.com:acme/docs.git",
    });
    await admitMember(A.service, W.service, pond.id, "member");
    await allowOwnDucks(A.service, pond.id, W.service);
    const view = await W.service.view(pond.id);
    expect(view.members.find((m) => m.you)).toMatchObject({ nest: null });
    await expect(
      W.service.publishThread(pond.id, { sessionId: "x", title: "t", agent: "claude", model: "m", mode: "own" }),
    ).rejects.toThrow(/no machine/);
    A.host.sessions.set("s", session("s"));
    const t = await A.bridge.share(pond.id, "s");
    await W.bridge.message(pond.id, t.id, "hello from the browser");
    const o = await A.bridge.runCommands(pond.id);
    expect(o[0]).toMatchObject({ ok: true });
    expect(A.host.sent[0]!.text).toBe("hello from the browser");
  });
});

describe("the Pond policy on the wire (docs/adr/0006-pond-policy.md)", () => {
  const ROOM = { reachDucks: "room", startDucks: "room" } as const;
  let A: Mac;
  let B: Mac;
  let C: Mac;
  let pondId = "";
  let threadId = "";
  beforeAll(async () => {
    A = mac("Polly");
    B = mac("Bram");
    C = mac("Cora");
    const pond = await A.service.createPond({ name: "Policy", projectId: "proj-Policy" });
    pondId = pond.id;
    // Room first, as a new Pond is: set before anyone is admitted, so the test fixture leaves it alone.
    await A.service.setPolicy(pondId, ROOM);
    await admitMember(A.service, B.service, pondId, "member");
    await admitMember(A.service, C.service, pondId, "member");
    A.host.sessions.set("p1", session("p1"));
    threadId = (await A.bridge.share(pondId, "p1")).id;
    await A.bridge.flush();
    await B.service.refresh(pondId);
    await C.service.refresh(pondId);
  });

  it("a Member's direct message to a Duck is refused under reachDucks room: on their Mac and, if forged, on the Owner's", async () => {
    expect(await B.bridge.message(pondId, threadId, "go faster")).toMatchObject({
      ok: false,
      state: "refused",
      line: expect.stringMatching(/Room/),
    });
    await rawCommand(B, pondId, { kind: "message", threadId, text: "forged" });
    expect(await A.bridge.runCommands(pondId)).toEqual([
      expect.objectContaining({ ok: false, reason: expect.stringMatching(/Room/) }),
    ]);
    expect(A.host.sent).toHaveLength(0);
  });
});

describe("the Owner answers an access request (13.2b)", () => {
  let clock = Date.now();
  let A: Mac;
  let B: Mac;
  let C: Mac;
  let pondId = "";
  const started: Array<{ text: string; agent: string; model: string }> = [];
  const duck = { action: "start-duck" as const, text: "Fix the footer", agent: "claude" as const, model: "m" };
  const ask = async (who: Mac, key: string, body: Record<string, unknown> = duck) => {
    await who.service.askOwner(pondId, { ...(body as typeof duck), key });
    await A.service.applyQueuedActsOf(pondId);
  };
  const lines: Array<{ text: string; ref?: string }> = [];
  // What the Member's Mac does when the Room line for its request arrives.
  const allowed = (who: Mac, ...keys: string[]) => who.service.noteAllowed(pondId, keys);
  beforeAll(async () => {
    let n = 0;
    A = mac("Ora", "Ora-mac", () => clock, {
      startChat: async (_projectId, spec) => {
        started.push({ text: spec.text, agent: spec.agent, model: spec.model });
        const id = `n${++n}`;
        A.host.sessions.set(id, session(id, { title: "New chat" }));
        return { sessionId: id };
      },
    });
    B = mac("Bex");
    C = mac("Cai");
    const pond = await A.service.createPond({ name: "Answers", projectId: "proj-Answers" });
    pondId = pond.id;
    A.service.on("line", (_p: string, r: { text: string; ref?: string }) => lines.push(r));
    await A.service.setPolicy(pondId, { reachDucks: "room", startDucks: "room" });
    await admitMember(A.service, B.service, pondId, "member");
    await admitMember(A.service, C.service, pondId, "member");
    A.host.sessions.set("p1", session("p1"));
    threadId = (await A.bridge.share(pondId, "p1")).id;
    await A.bridge.flush();
    await B.service.refresh(pondId);
    await C.service.refresh(pondId);
  });

  it("Allow once starts exactly one Duck with the Member's message, leaves the policy alone, and cannot be used again", async () => {
    await ask(B, "ans-key-0001");
    // 13.2c: the Owner's Mac lists it for the Room's Needs you; the Member's Mac lists nothing to answer.
    expect(A.service.ownerRequests(pondId).map((r) => r.key)).toEqual(["ans-key-0001"]);
    expect(B.service.ownerRequests(pondId)).toEqual([]);
    lines.length = 0;
    const policy = (await A.service.view(pondId)).policy;
    expect(await A.service.answerRequest(pondId, "ans-key-0001", { choice: "allow-once" })).toEqual({
      key: "ans-key-0001",
      state: "allowed",
    });
    expect(started).toEqual([{ text: "Fix the footer", agent: "claude", model: "m" }]);
    // Allow once leaves no Room line (13.6): only the signal the Member's Mac stops saying "Waiting" by, never a decline.
    expect(lines.filter((l) => l.ref)).toEqual([expect.objectContaining({ text: "allowed", ref: "ok1:ans-key-0001" })]);
    expect(lines.some((l) => /allowed to|let /.test(l.text))).toBe(false);
    expect((await A.service.view(pondId)).policy).toEqual(policy);
    expect((await A.service.view(pondId)).requests ?? []).toEqual([]);
    expect(A.service.ownerRequests(pondId)).toEqual([]);
    // The thread is the Member's: their request id is on it.
    expect((await A.service.threads(pondId)).some((t) => t.requester?.requestId === "ans-key-0001")).toBe(true);
    // A second answer is a 409, a second replay starts nothing, and no other start of theirs may use the grant.
    await expect(A.service.answerRequest(pondId, "ans-key-0001", { choice: "allow-once" })).rejects.toMatchObject({
      status: 409,
    });
    await expect(A.service.replayRequest(pondId, "ans-key-0001")).rejects.toMatchObject({ status: 409 });
    const from = { id: B.service.me.id, name: "Bex", role: "member" as const };
    await expect(
      A.service.receiveStart(pondId, from, {
        id: "x1",
        kind: "start",
        threadId: "",
        issuedAt: clock,
        expiresAt: clock,
        nonce: "",
        text: "Again",
        agent: "claude",
        model: "m",
        requestId: "x1",
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(started).toHaveLength(1);
    // Until the Member's Mac hears it, it still says "waiting"; then it asks again like anyone.
    await expect(B.service.askOwner(pondId, { ...duck, key: "ans-key-0011" })).rejects.toThrow(/already asked/);
    allowed(B, "ans-key-0001");
    expect((await B.service.view(pondId)).requests).toBeUndefined();
  });
});

void FlotillaError;
