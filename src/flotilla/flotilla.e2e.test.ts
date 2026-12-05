import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { RtdbRest } from "../remote/rtdb-rest.js";
import { FakeRtdb } from "../remote/fake-rtdb.js";
import type { HostEvent } from "../native/host.js";
import type { MessageRow, RequestRow, Resolution, SessionRow } from "../native/types.js";
import { FlotillaBridge, type HostPort } from "./bridge.js";
import { openAt, randomId, sealAt, signedText, signText } from "./crypto.js";
import { FlotillaService } from "./service.js";
import { FlotillaError, readCommand } from "./types.js";
import { VIEWERS_CANT_START } from "../shared/pond-policy.js";
import { IDEMPOTENCY_KEY } from "../shared/pond-wire.js";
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

  it("shares a thread; events arrive in order and resume by seq", async () => {
    A.host.sessions.set(SID, session(SID, { workspaceId: "w1" }));
    A.host.say(SID, "user/text", { text: "Fix the login" }, "user");
    const thread = await A.bridge.share(pondId, SID);
    threadId = thread.id;
    A.host.say(SID, "assistant", {
      message: {
        content: [
          { type: "text", text: "Looking." },
          { type: "tool_use", id: "tu1", name: "Read", input: { file_path: "/a/login.ts" } },
        ],
      },
    });
    A.host.say(SID, "user", { message: { content: [{ type: "tool_result", tool_use_id: "tu1" }] } });
    A.host.ask(SID, "q1");
    await A.bridge.flush();
    const all = await B.service.readEvents(pondId, threadId, 0);
    expect(all.events.map((e) => e.type)).toEqual(["user", "state", "agent", "tool", "tool", "question"]);
    expect(all.events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(all.events[0]).toMatchObject({ type: "user", by: A.service.me.id });
    expect(all.events[4]).toMatchObject({ type: "tool", label: "Read login.ts", state: "done" });
    expect((await B.service.readEvents(pondId, threadId, 4)).events.map((e) => e.seq)).toEqual([5, 6]);
    expect((await V.service.readEvents(pondId, threadId, 0)).events).toHaveLength(6);
    const seen = (await B.service.threads(pondId))[0]!;
    expect(seen).toMatchObject({ id: threadId, starterName: "Sibhi", state: "idle" });
    expect(seen.sessionId).toBeUndefined();
    expect(seen).toMatchObject({ workspace: "ushuaia", branch: "feat/x" });
    expect(seen.participants).toEqual([expect.objectContaining({ memberId: A.service.me.id, name: "Sibhi" })]);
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

  it("every document a Mac writes for the Owner's Mac carries a fresh valid idempotency key (21.6a)", async () => {
    const put = vi
      .spyOn(FlotillaService.prototype as unknown as { put: () => Promise<void> }, "put")
      .mockResolvedValue(undefined as never);
    try {
      await B.service.requestArtifacts(pondId);
      await B.service.sendCommand(pondId, threadId, { kind: "diff" } as never).catch(() => undefined);
      await B.service.queueForOwner(pondId, { removeDevice: "gone-device" });
      const written = (put.mock.calls as unknown as Array<[unknown, string, string, Record<string, unknown>]>).filter(
        ([, kind]) => kind === "tcmds" || kind === "rposts",
      );
      expect(written.length).toBeGreaterThanOrEqual(2);
      for (const [, , , doc] of written) expect(doc["key"]).toMatch(IDEMPOTENCY_KEY);
      expect(new Set(written.map(([, , , doc]) => doc["key"])).size).toBe(written.length);
      const cmd = written.find(([, kind]) => kind === "tcmds")![3];
      expect(readCommand(cmd)?.key).toBe(cmd["key"]);
    } finally {
      put.mockRestore();
    }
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

  it("a thread running without asking refuses other members' messages", async () => {
    A.host.sessions.set(SID, session(SID, { permissionMode: "bypassPermissions" }));
    await B.bridge.message(pondId, threadId, "do anything");
    expect((await A.bridge.runCommands(pondId))[0]).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/without asking/),
    });
    expect(A.host.sent.some((s) => s.text === "do anything")).toBe(false);
    A.host.sessions.set(SID, session(SID));
  });

  it("answers a question with a hold; the second answer is a 409", async () => {
    expect(await B.bridge.hold(pondId, "q1")).toMatchObject({ ok: true });
    await expect(A.bridge.answer(pondId, threadId, "q1", "3000")).rejects.toMatchObject({
      status: 409,
      extra: { heldBy: "Aarav" },
    });
    // A viewer cannot answer at all (permissions.ts): refused before the hold is even looked at.
    await expect(V.bridge.answer(pondId, threadId, "q1", "3000")).rejects.toMatchObject({ status: 403 });
    await B.bridge.answer(pondId, threadId, "q1", "4000");
    expect((await A.bridge.runCommands(pondId))[0]).toMatchObject({ ok: true, kind: "answer" });
    expect(A.host.responded).toEqual([
      {
        requestId: "q1",
        resolution: {
          decision: "allow",
          answers: { "Which port?": "4000" },
          // the member who answered is the approver (21.8)
          approver: { kind: "person", id: expect.any(String), name: "Aarav" },
        },
      },
    ]);
    await A.bridge.flush();
    await expect(B.bridge.answer(pondId, threadId, "q1", "3000")).rejects.toMatchObject({ status: 409 });
  });

  it("a private thread is hidden and its events go", async () => {
    await A.service.setThreadPrivate(pondId, threadId, true);
    expect((await B.service.threads(pondId)).filter((t) => t.id === threadId)).toHaveLength(0);
    await expect(B.service.sendCommand(pondId, threadId, { kind: "message", text: "hi" })).rejects.toThrow(
      /no longer shared/,
    );
    await expect(B.service.readEvents(pondId, threadId, 0)).rejects.toThrow();
    expect(rtdb.tree.list(`channels/${pondId}/tevents`)).toHaveLength(0);
    await rawCommand(B, pondId, { kind: "message", threadId, text: "sneak" });
    expect((await A.bridge.runCommands(pondId))[0]).toMatchObject({ ok: false, reason: "that thread is private" });
    expect((await A.service.threads(pondId)).find((t) => t.id === threadId)?.private).toBe(true);
    // A private thread still shows who took part, and keeps counting turns that pass through the host.
    A.host.say(SID, "user/text", { text: "private note" }, "user");
    await new Promise((r) => setTimeout(r, 20));
    const priv = (await A.service.threads(pondId)).find((t) => t.id === threadId)!;
    expect(priv.participants!.map((p) => p.name)).toEqual(["Sibhi", "Aarav"]);
    expect(priv).toMatchObject({ workspace: "ushuaia", branch: "feat/x" });
    await A.service.setThreadPrivate(pondId, threadId, false);
    await A.bridge.flush();
    expect((await B.service.readEvents(pondId, threadId, 0)).events.length).toBeGreaterThan(0);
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

  it("key files are 0600", () => {
    for (const f of ["identity.json", "ponds.json"]) {
      expect(fs.statSync(path.join(A.dir, "flotilla", f)).mode & 0o777).toBe(0o600);
    }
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

  it("wakes on a store change (watch)", async () => {
    const A = mac("Owner4");
    const pond = await A.service.createPond({ name: "W", projectId: "proj-W" });
    const seen: string[] = [];
    A.service.on("changed", (id: string) => seen.push(id));
    A.service.watch(pond.id);
    await new Promise((r) => setTimeout(r, 100));
    await new RtdbRest(url).set(`channels/${pond.id}/presence/x`, { box: "1.zz", at: 1 });
    for (let i = 0; i < 40 && seen.length === 0; i++) await new Promise((r) => setTimeout(r, 50));
    expect(seen).toContain(pond.id);
    A.service.stop();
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

  it("a Pond's policy defaults to Room first and reaches Members through the signed meta document", async () => {
    const view = await B.service.view(pondId);
    expect(view.policy).toEqual(ROOM);
    expect(view.me.can).toMatchObject({ "post-room": true, "make-task": true });
    expect(view.me.can!["message-duck"]).toMatch(/Room/);
    expect(view.me.can!["start-duck"]).toMatch(/Room/);
    // run-own-duck (Beta) is askable here because this suite turns the own-Ducks flag on.
    expect(view.me.askable).toEqual(["start-duck", "run-own-duck", "message-duck"]);
    expect(view.me.can!["set-policy"]).toBe("Only the Owner can do that.");
    expect((await A.service.view(pondId)).me.can).toMatchObject({ "set-policy": true, "message-duck": true });
    expect(view.members.find((m) => m.you)?.policy).toMatchObject({ reachDucks: "room", startDucks: "room" });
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

  it("only the Owner sets the policy", async () => {
    await expect(B.service.setPolicy(pondId, { reachDucks: "direct" })).rejects.toThrow(/Only an owner/);
    await expect(A.service.setPolicy(pondId, { reachDucks: "everyone" })).rejects.toThrow(/room or directly/);
  });

  it("a per-person override lets that Member message the Duck, and nobody else", async () => {
    await A.service.setPolicy(pondId, { overrides: { [B.service.me.id]: { reachDucks: "direct" } } });
    await B.service.refresh(pondId);
    await C.service.refresh(pondId);
    const mine = await B.service.view(pondId);
    expect(mine.me.can!["message-duck"]).toBe(true);
    expect(mine.me.policy).toMatchObject({ reachDucks: "direct", custom: { reachDucks: true } });
    expect(await B.bridge.message(pondId, threadId, "Use port 4000")).toMatchObject({ ok: true });
    expect(await A.bridge.runCommands(pondId)).toEqual([expect.objectContaining({ ok: true, kind: "message" })]);
    expect(A.host.sent.map((s) => s.text)).toEqual(["Use port 4000"]);
    expect(await C.bridge.message(pondId, threadId, "me too")).toMatchObject({ ok: false, state: "refused" });
    // The Owner's page says each person's effective policy.
    const seen = (await A.service.view(pondId)).members;
    expect(seen.find((m) => m.id === B.service.me.id)?.policy).toMatchObject({ reachDucks: "direct" });
    expect(seen.find((m) => m.id === C.service.me.id)?.policy).toMatchObject({ reachDucks: "room" });
  });

  it("reachDucks direct for everyone, then back to room: the next message follows at once", async () => {
    await A.service.setPolicy(pondId, { reachDucks: "direct", overrides: { [B.service.me.id]: null } });
    await C.service.refresh(pondId);
    expect(await C.bridge.message(pondId, threadId, "now it works")).toMatchObject({ ok: true });
    expect(await A.bridge.runCommands(pondId)).toEqual([expect.objectContaining({ ok: true })]);
    await A.service.setPolicy(pondId, ROOM);
    await C.service.refresh(pondId);
    expect(await C.bridge.message(pondId, threadId, "again")).toMatchObject({ ok: false });
  });

  it("asking for a Duck: refused under startDucks room, started under members", async () => {
    const asked = { text: "Fix the footer", agent: "claude", model: "m" };
    await expect(B.service.requestStart(pondId, asked)).rejects.toThrow(/Room/);
    // A forged start command is refused by the Owner's Mac too.
    await rawCommand(B, pondId, { kind: "start", threadId: "", text: "forged", agent: "claude", model: "m" });
    expect(await A.bridge.runCommands(pondId)).toEqual([
      expect.objectContaining({ ok: false, reason: expect.stringMatching(/Room/) }),
    ]);

    const started: string[] = [];
    A.service.setOwnerStarter(async (_pond, request) => void started.push(request.text));
    await A.service.setPolicy(pondId, { startDucks: "members" });
    await B.service.refresh(pondId);
    await B.service.requestStart(pondId, { ...asked, text: "Second Duck" });
    await A.service.applyQueuedActsOf(pondId);
    expect(started).toEqual(["Second Duck"]);
    A.service.setOwnerStarter(null);
  });

  it("a Member overridden to startDucks members starts a Duck directly; the others stay held (through standing)", async () => {
    await A.service.setPolicy(pondId, { startDucks: "room" });
    await A.service.setPolicy(pondId, { overrides: { [B.service.me.id]: { startDucks: "members" } } });
    await B.service.refresh(pondId);
    await C.service.refresh(pondId);
    const started: string[] = [];
    A.service.setOwnerStarter(async (_pond, request) => void started.push(request.text));
    await B.service.requestStart(pondId, { text: "Direct Duck", agent: "claude", model: "m" });
    await A.service.applyQueuedActsOf(pondId);
    expect(started).toEqual(["Direct Duck"]);
    await expect(C.service.requestStart(pondId, { text: "Nope", agent: "claude", model: "m" })).rejects.toThrow(/Room/);
    A.service.setOwnerStarter(null);
    await A.service.setPolicy(pondId, { overrides: { [B.service.me.id]: null } });
  });
});

describe("access requests (13.2a)", () => {
  let clock = Date.now();
  let A: Mac;
  let B: Mac;
  let V: Mac;
  let pondId = "";
  const duck = { action: "start-duck" as const, text: "Fix the footer", agent: "claude" as const, model: "m" };
  const ownerRequests = async () => (await A.service.view(pondId)).requests ?? [];
  beforeAll(async () => {
    A = mac("Ora", "Ora-mac", () => clock);
    B = mac("Bex");
    V = mac("Val");
    const pond = await A.service.createPond({ name: "Asks", projectId: "proj-Asks" });
    pondId = pond.id;
    await A.service.setPolicy(pondId, { reachDucks: "room", startDucks: "room" });
    await admitMember(A.service, B.service, pondId, "member");
    await admitMember(A.service, V.service, pondId, "viewer");
  });

  it("a Member asks start-duck: one open request on the Owner's view; the same key again is a no-op", async () => {
    const { key } = await B.service.askOwner(pondId, { ...duck, key: "ask-key-0001" });
    expect(key).toBe("ask-key-0001");
    await A.service.applyQueuedActsOf(pondId);
    expect(await ownerRequests()).toEqual([
      expect.objectContaining({ key, action: "start-duck", text: "Fix the footer", state: "open", mine: false }),
    ]);
    // The same key again (a retry): the Member's Mac and the Owner's Mac both settle on the one request.
    expect((await B.service.askOwner(pondId, { ...duck, key })).key).toBe(key);
    await B.service.queueForOwner(pondId, { key, ask: duck });
    await A.service.applyQueuedActsOf(pondId);
    expect(await ownerRequests()).toHaveLength(1);
    // The Member's own side says it, with its state.
    expect((await B.service.view(pondId)).requests).toEqual([
      expect.objectContaining({ key, state: "open", mine: true }),
    ]);
    // A start request still lists in `starts`, for the clients that read it.
    expect((await A.service.view(pondId)).starts).toEqual([expect.objectContaining({ requestId: key })]);
  });

  it("a second ask for the same action under another key is refused, here and on the Owner's Mac", async () => {
    await expect(B.service.askOwner(pondId, { ...duck, text: "Other", key: "ask-key-0002" })).rejects.toThrow(
      /already asked/,
    );
    await B.service.queueForOwner(pondId, { key: "ask-key-0003", ask: { ...duck, text: "Other" } });
    await A.service.applyQueuedActsOf(pondId);
    expect(await ownerRequests()).toEqual([expect.objectContaining({ text: "Fix the footer" })]);
  });

  it("Withdraw settles the open request on both Macs, and a new ask is then allowed", async () => {
    await B.service.withdrawAsk(pondId, "ask-key-0001");
    expect((await B.service.view(pondId)).requests).toBeUndefined();
    await A.service.applyQueuedActsOf(pondId);
    expect(await ownerRequests()).toEqual([]);
    await expect(B.service.withdrawAsk(pondId, "ask-key-0001")).rejects.toThrow(/no longer waiting/);
    await B.service.askOwner(pondId, { ...duck, key: "ask-key-0004" });
    await A.service.applyQueuedActsOf(pondId);
    expect(await ownerRequests()).toHaveLength(1);
    // Someone else's withdraw does not settle it.
    await V.service.queueForOwner(pondId, { withdraw: { key: "ask-key-0004" } });
    await A.service.applyQueuedActsOf(pondId);
    expect(await ownerRequests()).toHaveLength(1);
    await B.service.withdrawAsk(pondId, "ask-key-0004");
    await A.service.applyQueuedActsOf(pondId);
    expect(await ownerRequests()).toEqual([]);
  });

  it("after a Decline a new ask inside 24 h is refused; after 24 h it is allowed (no caches involved)", async () => {
    await B.service.askOwner(pondId, { ...duck, key: "ask-key-0005" });
    await A.service.applyQueuedActsOf(pondId);
    await A.bridge.declineStart(pondId, "ask-key-0005");
    expect(await ownerRequests()).toEqual([]);
    // The Owner's own record decides, not the Member's caches: even with the Member's `answered` cleared it holds.
    B.service.noteAnswered(pondId, ["ask-key-0005"]);
    clock += 23 * 3600_000;
    await B.service.queueForOwner(pondId, { key: "ask-key-0006", ask: duck });
    await A.service.applyQueuedActsOf(pondId);
    expect(await ownerRequests()).toEqual([]);
    clock += 2 * 3600_000;
    await B.service.queueForOwner(pondId, { key: "ask-key-0007", ask: duck });
    await A.service.applyQueuedActsOf(pondId);
    expect(await ownerRequests()).toEqual([expect.objectContaining({ key: "ask-key-0007", state: "open" })]);
  });

  it("only an askable refusal can be asked: a Viewer, the Owner and an Owner-only action cannot", async () => {
    await expect(V.service.askOwner(pondId, { ...duck, key: "ask-key-0008" })).rejects.toThrow();
    await expect(A.service.askOwner(pondId, { ...duck, key: "ask-key-0009" })).rejects.toThrow(/your own Mac/);
    await expect(
      B.service.askOwner(pondId, { ...duck, action: "stop" as never, key: "ask-key-0010" }),
    ).rejects.toThrow();
    // A forged ask from a Viewer is dropped by the Owner's Mac too.
    await V.service.queueForOwner(pondId, { key: "ask-key-0011", ask: duck });
    await A.service.applyQueuedActsOf(pondId);
    expect((await ownerRequests()).map((r) => r.memberId)).toEqual([B.service.me.id]);
    // Once the policy lets Members start Ducks there is nothing to ask for.
    await A.service.setPolicy(pondId, { startDucks: "members" });
    await B.service.refresh(pondId);
    await expect(B.service.askOwner(pondId, { ...duck, key: "ask-key-0012" })).rejects.toThrow(/without asking/);
  });
});

describe("the Owner answers an access request (13.2b)", () => {
  let clock = Date.now();
  let A: Mac;
  let B: Mac;
  let C: Mac;
  let pondId = "";
  let threadId = "";
  const started: Array<{ text: string; agent: string; model: string }> = [];
  const duck = { action: "start-duck" as const, text: "Fix the footer", agent: "claude" as const, model: "m" };
  const ask = async (who: Mac, key: string, body: Record<string, unknown> = duck) => {
    await who.service.askOwner(pondId, { ...(body as typeof duck), key });
    await A.service.applyQueuedActsOf(pondId);
  };
  const lines: Array<{ text: string; ref?: string }> = [];
  // What the Member's Mac does when the Room line for its request arrives.
  const allowed = (who: Mac, ...keys: string[]) => who.service.noteAllowed(pondId, keys);
  const overrides = async () => (await A.service.view(pondId)).policy?.overrides;
  const ownerDevice = () => ({ id: A.service.me.id, name: "Ora", role: "owner" as const });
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

  it("Allow once on a message delivers the Member's words to that Duck, attributed, once", async () => {
    await ask(B, "ans-key-0002", { action: "message-duck", text: "Use port 4000", threadId });
    await A.service.answerRequest(pondId, "ans-key-0002", { choice: "allow-once" });
    expect(A.host.sent).toEqual([
      { id: "p1", text: "Use port 4000", mode: "queue", author: { id: B.service.me.id, name: "Bex" } },
    ]);
    await expect(A.service.replayRequest(pondId, "ans-key-0002")).rejects.toMatchObject({ status: 409 });
    expect(A.host.sent).toHaveLength(1);
    // Nothing was changed for next time: Bex's own message to the Duck is still refused on the Owner's Mac.
    expect(await overrides()).toBeUndefined();
    allowed(B, "ans-key-0002");
  });

  it("Always allow writes that person's override (and only theirs) and the request starts", async () => {
    await ask(C, "ans-key-0003");
    lines.length = 0;
    await A.service.answerRequest(pondId, "ans-key-0003", { choice: "always-allow" });
    // Always allow leaves one quiet Room line.
    expect(lines.filter((l) => / let /.test(l.text) || /changed what/.test(l.text)).map((l) => l.text)).toEqual([
      "Ora let Cai start Ducks",
    ]);
    expect(started.map((s) => s.text)).toEqual(["Fix the footer", "Fix the footer"]);
    expect(await overrides()).toEqual({ [C.service.me.id]: { startDucks: "members" } });
    allowed(C, "ans-key-0003");
    await C.service.refresh(pondId);
    expect((await C.service.view(pondId)).me.can["start-duck"]).toBe(true);
    await B.service.refresh(pondId);
    expect((await B.service.view(pondId)).me.can["start-duck"]).not.toBe(true);
  });

  it("Always allow on a message sets reachDucks direct for that person", async () => {
    await ask(C, "ans-key-0004", { action: "message-duck", text: "And lint", threadId });
    await A.service.answerRequest(pondId, "ans-key-0004", { choice: "always-allow" });
    expect(await overrides()).toEqual({ [C.service.me.id]: { startDucks: "members", reachDucks: "direct" } });
    expect(A.host.sent.at(-1)).toMatchObject({ text: "And lint" });
    allowed(C, "ans-key-0004");
  });

  it("Decline says the reason (bounded) in the Room and blocks asking again for 24 h", async () => {
    await ask(B, "ans-key-0005");
    lines.length = 0;
    await A.service.answerRequest(pondId, "ans-key-0005", { choice: "decline", reason: `Not now ${"x".repeat(400)}` });
    expect(lines).toHaveLength(1);
    expect(lines[0]!.ref).toBe("ans-key-0005");
    expect(lines[0]!.text).toMatch(/^declined the duck "Fix the footer": Not now x+$/);
    expect(lines[0]!.text.length).toBeLessThanOrEqual('declined the duck "Fix the footer": '.length + 200);
    expect(started).toHaveLength(2);
    await expect(A.service.answerRequest(pondId, "ans-key-0005", { choice: "allow-once" })).rejects.toMatchObject({
      status: 409,
    });
    await expect(A.service.answerRequest(pondId, "nope", { choice: "decline" })).rejects.toMatchObject({ status: 404 });
    await B.service.queueForOwner(pondId, { key: "ans-key-0006", ask: duck });
    await A.service.applyQueuedActsOf(pondId);
    expect((await A.service.view(pondId)).requests ?? []).toEqual([]);
    clock += 25 * 3600_000;
    await B.service.queueForOwner(pondId, { key: "ans-key-0007", ask: duck });
    await A.service.applyQueuedActsOf(pondId);
    expect((await A.service.view(pondId)).requests).toEqual([expect.objectContaining({ key: "ans-key-0007" })]);
    await A.service.answerRequest(pondId, "ans-key-0007", { choice: "decline" });
  });

  it("the Owner's web device answers with an `answer` act; a Member's act is dropped; a repeat is a no-op", async () => {
    B.service.noteAnswered(pondId, ["ans-key-0005"]);
    await ask(B, "ans-key-0008", { action: "message-duck", text: "Hello", threadId });
    const before = A.host.sent.length;
    const act = { key: "act-key-00001", answer: { key: "ans-key-0008", choice: "allow-once" as const } };
    await A.service.applyMemberAct(pondId, { id: B.service.me.id, name: "Bex", role: "member" }, act);
    expect(A.host.sent).toHaveLength(before);
    await A.service.applyMemberAct(pondId, ownerDevice(), act);
    expect(A.host.sent).toHaveLength(before + 1);
    await A.service.applyMemberAct(pondId, ownerDevice(), act);
    expect(A.host.sent).toHaveLength(before + 1);
    // Decline by act, with its reason.
    allowed(B, "ans-key-0008");
    await ask(B, "ans-key-0010", { action: "message-duck", text: "Hello", threadId });
    lines.length = 0;
    await A.service.applyMemberAct(pondId, ownerDevice(), {
      key: "act-key-00002",
      answer: { key: "ans-key-0010", choice: "decline", reason: "Ask in the Room" },
    });
    expect(lines).toEqual([expect.objectContaining({ text: expect.stringContaining("Ask in the Room") })]);
  });

  it("only the Owner answers: a Member's own call is refused", async () => {
    await expect(B.service.answerRequest(pondId, "ans-key-0010", { choice: "allow-once" })).rejects.toMatchObject({
      status: 403,
    });
  });
});

describe("a Viewer's start command (through standing)", () => {
  it("is refused with the Viewer sentence by the Owner's Mac", async () => {
    const A = mac("Olive");
    const V = mac("Vic");
    const pond = await A.service.createPond({ name: "Viewing", projectId: "proj-Viewing" });
    await admitMember(A.service, V.service, pond.id, "viewer");
    await rawCommand(V, pond.id, { kind: "start", threadId: "", text: "forged", agent: "claude", model: "m" });
    expect(await A.bridge.runCommands(pond.id)).toEqual([
      expect.objectContaining({ ok: false, reason: VIEWERS_CANT_START }),
    ]);
  });
});

describe("the Duck document's status (01.9a)", () => {
  /** The Owner's sealed Duck document, opened as the Owner's Mac wrote it. */
  async function duckDoc(A: Mac, pondId: string, threadId: string): Promise<Record<string, unknown>> {
    const docPath = `channels/${pondId}/threads/${threadId}`;
    const doc = await new RtdbRest(url).get(docPath);
    const pond = JSON.parse(fs.readFileSync(path.join(A.dir, "flotilla", "ponds.json"), "utf8")).ponds[pondId];
    const dot = String(doc!.box).indexOf(".");
    return openAt(pond.keys[String(doc!.box.slice(0, dot))], docPath, doc!.box.slice(dot + 1));
  }
  const request = (A: Mac, sessionId: string, id: string, kind: RequestRow["kind"]) => {
    const row: RequestRow = {
      id,
      sessionId,
      kind,
      payload: { toolName: "Bash", input: { command: "ls" } },
      createdAt: "now",
      resolvedAt: null,
      resolution: null,
    };
    A.host.requests.push(row);
    A.host.emit("event", { type: "request", sessionId, request: row } satisfies HostEvent);
    A.host.emit("event", { type: "status", sessionId, status: "awaiting_approval" } satisfies HostEvent);
  };

  it("carries the reason a waiting Duck needs the Owner, nothing for a working one, and is not re-sealed unchanged", async () => {
    const A = mac("Sibhi");
    const pond = await A.service.createPond({ name: "Status", projectId: "proj-Status" });
    A.host.sessions.set("s1", session("s1"));
    const thread = await A.bridge.share(pond.id, "s1");
    const sets: string[] = [];
    const original = RtdbRest.prototype.set;
    const spy = vi.spyOn(RtdbRest.prototype, "set").mockImplementation(function (this: RtdbRest, p, d, o) {
      if (p.startsWith(`channels/${pond.id}/threads/`)) sets.push(p);
      return original.call(this, p, d, o);
    });
    try {
      A.host.emit("event", { type: "status", sessionId: "s1", status: "working" } satisfies HostEvent);
      await A.bridge.flush();
      expect(await duckDoc(A, pond.id, thread.id)).toMatchObject({ state: "working" });
      expect((await duckDoc(A, pond.id, thread.id)).status).toBeUndefined();

      request(A, "s1", "r1", "tool");
      await A.bridge.flush();
      expect(await duckDoc(A, pond.id, thread.id)).toMatchObject({
        state: "waiting",
        status: { needsYou: { reason: "approval" } },
      });

      A.host.respond("r1", { decision: "allow" });
      A.host.emit("event", { type: "status", sessionId: "s1", status: "working" } satisfies HostEvent);
      await A.bridge.flush();
      expect((await duckDoc(A, pond.id, thread.id)).status).toBeUndefined();

      request(A, "s1", "r2", "plan");
      A.host.emit("event", { type: "status", sessionId: "s1", status: "awaiting_plan" } satisfies HostEvent);
      await A.bridge.flush();
      expect(await duckDoc(A, pond.id, thread.id)).toMatchObject({ status: { needsYou: { reason: "plan" } } });

      sets.length = 0;
      await A.bridge.flush();
      await A.bridge.flush();
      expect(sets).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });
});

void FlotillaError;
