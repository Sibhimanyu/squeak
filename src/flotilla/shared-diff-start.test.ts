import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { RtdbRest } from "../remote/rtdb-rest.js";
import { FakeRtdb } from "../remote/fake-rtdb.js";
import type { HostEvent } from "../native/host.js";
import type { MessageRow, RequestRow, SessionRow } from "../native/types.js";
import { FlotillaBridge, type BridgeOptions, type HostPort } from "./bridge.js";
import { randomId, sealAt, signedText, signText } from "./crypto.js";
import { FlotillaService } from "./service.js";
import { MAX_DIFF_RESULT_BYTES, START_PER_HOUR, type ChangedFiles } from "./types.js";
import { START_FROM_ROOM } from "../shared/pond-policy.js";
import { allowOwnDucks } from "./own-ducks.test-fixture.js";
import { admitMember } from "./admit-member.test-fixture.js";
import { named } from "./named-account.test-fixture.js";

class FakeHost extends EventEmitter implements HostPort {
  sessions = new Map<string, SessionRow>();
  messages: MessageRow[] = [];
  sent: Array<{ id: string; text: string }> = [];
  notes: string[] = [];
  patches = new Map<string, string>();
  changed: ChangedFiles | null = {
    files: 2,
    added: 5,
    removed: 1,
    paths: ["src/a.ts", "README.md"],
    fileStats: [
      { path: "src/a.ts", changes: 4 },
      { path: "README.md", changes: 2 },
    ],
  };
  onEvent(l: (e: HostEvent) => void) {
    this.on("event", l);
    return () => void this.off("event", l);
  }
  getSession = (id: string) => this.sessions.get(id) ?? null;
  messagesAfter = (id: string, seq: number) => this.messages.filter((m) => m.sessionId === id && m.seq > seq);
  openRequests = (): RequestRow[] => [];
  async send(id: string, text: string) {
    this.sent.push({ id, text });
    return { queued: false };
  }
  respond(): void {}
  stopped: string[] = [];
  async stop(id: string) {
    this.stopped.push(id);
  }
  /** 21.12b: the chat's waiting messages, and what was done to them (by whom). */
  waiting: Array<{ id: string; author?: { id: string; name: string } }> = [];
  queueLog: Array<{ call: string; queuedId: string; text?: string; by: unknown }> = [];
  queue = () => this.waiting;
  removeQueued(_id: string, queuedId: string, by?: unknown) {
    this.queueLog.push({ call: "remove", queuedId, by });
  }
  editQueued(_id: string, queuedId: string, patch: { text: string }, by?: unknown) {
    this.queueLog.push({ call: "edit", queuedId, text: patch.text, by });
  }
  async steerQueued(_id: string, queuedId: string, by?: unknown) {
    this.queueLog.push({ call: "steer", queuedId, by });
  }
  note(_id: string, text: string) {
    this.notes.push(text);
  }
  setGuestTurn() {}
  async diff(_id: string, file: string) {
    return this.patches.get(file) ?? null;
  }
  async changes() {
    return this.changed;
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
  delete process.env.SQUEAK_POND_OWN_THREADS;
  await rtdb.stop();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

type Mac = ReturnType<typeof mac>;
function mac(name: string, options: BridgeOptions = {}, clock?: { now: number }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flotilla-"));
  dirs.push(dir);
  const service = new FlotillaService({
    store: new RtdbRest(url),
    supportDir: dir,
    account: named(name),
    nest: name + "-mac",
    ...(clock ? { now: () => clock.now } : {}),
  });
  const host = new FakeHost();
  const bridge = new FlotillaBridge(service, host, { flushMs: 60_000, ...options });
  bridge.start();
  return { dir, service, host, bridge };
}

async function rawCommand(
  who: Mac,
  pondId: string,
  body: Record<string, unknown>,
  opts: { keysFrom?: Mac; at?: number } = {},
) {
  const identity = JSON.parse(fs.readFileSync(path.join(who.dir, "flotilla", "identity.json"), "utf8")).identity;
  const holder = opts.keysFrom ?? who;
  const pond = JSON.parse(fs.readFileSync(path.join(holder.dir, "flotilla", "ponds.json"), "utf8")).ponds[pondId];
  const id = randomId(12);
  const docPath = `channels/${pondId}/tcmds/${id}`;
  const now = opts.at ?? Date.now();
  const cmd = { id, issuedAt: now, expiresAt: now + 60_000, nonce: randomId(12), ...body };
  const box = `${pond.current}.${sealAt(pond.keys[String(pond.current)], docPath, cmd)}`;
  await new RtdbRest(url).set(docPath, {
    box,
    sig: signText(identity.privateKey, signedText(docPath, box)),
    device: who.service.me.id,
    at: now,
  });
  return id;
}

describe("a member reads the changes of someone else's thread", () => {
  const clock = { now: Date.now() };
  let A: Mac;
  let B: Mac;
  let V: Mac;
  let C: Mac;
  let pondId = "";
  let threadId = "";
  let privateId = "";
  // A member's Mac asks for a diff only in a "git" pond: the stashed own-threads flag on, and a Git remote. In a remote
  // pond it refuses before asking (own-threads-off.test.ts); the owner's Mac answers the same either way.
  beforeAll(async () => {
    process.env.SQUEAK_POND_OWN_THREADS = "on";
    A = mac("Sibhi", {}, clock);
    B = mac("Aarav", {}, clock);
    V = mac("Vera", {}, clock);
    C = mac("Chris");
    await C.service.createPond({ name: "Elsewhere", projectId: "proj-Elsewhere" });
    pondId = (
      await A.service.createPond({ name: "Site", projectId: "proj-Site", gitRemote: "git@github.com:acme/site.git" })
    ).id;
    for (const [m, role] of [
      [B, "member"],
      [V, "viewer"],
    ] as const) {
      await admitMember(A.service, m.service, pondId, role);
      await allowOwnDucks(A.service, pondId, m.service);
    }
    A.host.sessions.set("s1", session("s1"));
    A.host.sessions.set("s2", session("s2", { title: "Secret" }));
    threadId = (await A.bridge.share(pondId, "s1")).id;
    privateId = (await A.bridge.share(pondId, "s2", { private: true })).id;
    A.host.patches.set("src/a.ts", "@@ -1 +1 @@\n-a\n+b\n");
  });

  it("a member gets the file list and one file's patch; nobody is polled", async () => {
    const { requestId } = await B.service.requestDiff(pondId, threadId);
    expect(await B.service.diffResult(pondId, threadId, requestId)).toBeNull();
    expect(await A.bridge.runCommands(pondId)).toEqual([expect.objectContaining({ ok: true, kind: "diff" })]);
    const list = (await B.service.diffResult(pondId, threadId, requestId))!;
    expect(list.files).toEqual([
      { path: "src/a.ts", changes: 4 },
      { path: "README.md", changes: 2 },
    ]);
    expect(list.summary).toEqual({ files: 2, added: 5, removed: 1 });
    expect(list.patch).toBeUndefined();
    const one = await B.service.requestDiff(pondId, threadId, "src/a.ts");
    await A.bridge.runCommands(pondId);
    expect((await B.service.diffResult(pondId, threadId, one.requestId))!.patch).toEqual({
      path: "src/a.ts",
      text: "@@ -1 +1 @@\n-a\n+b\n",
      truncated: false,
    });
  });

  it("a viewer may read the changes", async () => {
    const { requestId } = await V.service.requestDiff(pondId, threadId, "src/a.ts");
    expect(await A.bridge.runCommands(pondId)).toEqual([expect.objectContaining({ ok: true, kind: "diff" })]);
    expect((await V.service.diffResult(pondId, threadId, requestId))!.patch?.text).toContain("+b");
  });

  it("the Owner stops a Duck on a Member's Mac; a Member or Viewer cannot, on the wire or by hand", async () => {
    B.host.sessions.set("b1", session("b1", { title: "Aarav's" }));
    B.host.sessions.set("b2", session("b2", { title: "Aarav's secret" }));
    const own = (await B.bridge.share(pondId, "b1")).id;
    const secret = (await B.bridge.share(pondId, "b2", { private: true })).id;
    await A.service.refresh(pondId);
    await A.service.sendCommandTo(pondId, own, { kind: "stop" });
    expect(await B.bridge.runCommands(pondId)).toEqual([expect.objectContaining({ ok: true, kind: "stop" })]);
    expect(B.host.stopped).toEqual(["b1"]);
    // a private Duck does not exist to the Owner either
    await rawCommand(A, pondId, { kind: "stop", threadId: secret });
    expect(await B.bridge.runCommands(pondId)).toEqual([
      expect.objectContaining({ ok: false, reason: "that thread is private" }),
    ]);
    // a Member's stop on the Owner's own Duck, and a Viewer's, are refused with the fixed sentence
    await expect(V.service.sendCommandTo(pondId, threadId, { kind: "stop" })).rejects.toThrow();
    for (const who of [B, V]) {
      await rawCommand(who, pondId, { kind: "stop", threadId });
      expect(await A.bridge.runCommands(pondId)).toEqual([
        expect.objectContaining({ ok: false, reason: "Only the Owner can stop a duck." }),
      ]);
    }
    expect(A.host.stopped).toEqual([]);
    // and a Member cannot stop another Member's Duck by hand
    await rawCommand(V, pondId, { kind: "stop", threadId: own });
    expect(await B.bridge.runCommands(pondId)).toEqual([
      expect.objectContaining({ ok: false, reason: "Only the Owner can stop a duck." }),
    ]);
    expect(B.host.stopped).toEqual(["b1"]);
  });

  it("a private thread is refused to a member's request and a hand-signed one", async () => {
    await expect(B.service.requestDiff(pondId, privateId)).rejects.toThrow(/no longer shared/);
    await rawCommand(B, pondId, { kind: "diff", threadId: privateId });
    expect(await A.bridge.runCommands(pondId)).toEqual([
      expect.objectContaining({ ok: false, reason: "that thread is private" }),
    ]);
  });

  it("someone who is not a member is refused", async () => {
    // Chris holds the pond key (as a leaked key would) but was never added: his signature names no member.
    await rawCommand(C, pondId, { kind: "diff", threadId }, { keysFrom: B });
    expect(await A.bridge.runCommands(pondId)).toEqual([
      expect.objectContaining({ ok: false, reason: "not a member" }),
    ]);
  });

  it("a path that is not among the changed files is refused", async () => {
    for (const bad of ["../../.ssh/id_rsa", "/etc/passwd", "other.ts"]) {
      await rawCommand(B, pondId, { kind: "diff", threadId, path: bad });
      expect(await A.bridge.runCommands(pondId)).toEqual([
        expect.objectContaining({ ok: false, reason: "that file is not in the changes" }),
      ]);
    }
  });

  it("a patch over the cap is cut and says so", async () => {
    A.host.patches.set("README.md", "x".repeat(MAX_DIFF_RESULT_BYTES + 500));
    const { requestId } = await B.service.requestDiff(pondId, threadId, "README.md");
    await A.bridge.runCommands(pondId);
    const got = (await B.service.diffResult(pondId, threadId, requestId))!;
    expect(got.patch!.truncated).toBe(true);
    expect(got.patch!.text.length).toBe(MAX_DIFF_RESULT_BYTES);
  });

  it("an answer expires after ten minutes and is deleted", async () => {
    const { requestId } = await B.service.requestDiff(pondId, threadId);
    await A.bridge.runCommands(pondId);
    expect(await B.service.diffResult(pondId, threadId, requestId)).not.toBeNull();
    const docPath = `channels/${pondId}/tevents/${threadId}-r${requestId}`;
    expect(await new RtdbRest(url).get(docPath)).not.toBeNull();
    clock.now += 11 * 60_000;
    // The next pass of the starter's Mac sweeps what it wrote.
    await A.bridge.runCommands(pondId);
    await new Promise((r) => setTimeout(r, 100));
    expect(await new RtdbRest(url).get(docPath)).toBeNull();
    expect(await B.service.diffResult(pondId, threadId, requestId)).toBeNull();
    clock.now += 0;
  });

  it("making the thread private withdraws what was asked of it", async () => {
    const { requestId } = await B.service.requestDiff(pondId, threadId);
    await A.bridge.runCommands(pondId);
    await A.service.setThreadPrivate(pondId, threadId, true);
    expect(await B.service.diffResult(pondId, threadId, requestId)).toBeNull();
    await A.service.setThreadPrivate(pondId, threadId, false);
  });
});

describe("a member starts a thread on the owner's Mac", () => {
  const clock = { now: Date.now() };
  let A: Mac;
  let B: Mac;
  let V: Mac;
  let pondId = "";
  const started: Array<{ projectId: string; spec: Record<string, unknown> }> = [];
  beforeAll(async () => {
    let next = 0;
    let host: FakeHost | null = null;
    A = mac(
      "Sibhi",
      {
        startChat: async (projectId, spec) => {
          started.push({ projectId, spec });
          const id = `n${++next}`;
          host!.sessions.set(id, session(id, { title: "New chat", permissionMode: spec.permissionMode }));
          return { sessionId: id };
        },
        permissionModeFor: () => "bypassPermissions",
      },
      clock,
    );
    host = A.host;
    B = mac("Aarav", {}, clock);
    V = mac("Vera", {}, clock);
    const created = await A.service.createPond({ name: "Notes", projectId: "proj1" });
    pondId = created.id;
    for (const [m, role] of [
      [B, "member"],
      [V, "viewer"],
    ] as const) {
      await admitMember(A.service, m.service, pondId, role);
      await m.service.refresh(pondId);
    }
  });

  it("the owner's Mac makes a normal chat in the pond's folder and publishes it for everyone, as soon as the Member asks", async () => {
    const { requestId } = await B.service.requestStart(pondId, {
      text: "Draft the outline",
      title: "Outline",
      agent: "claude",
      model: "claude-opus",
    });
    // Under `startDucks: members` the Owner's Mac starts it at once.
    await A.bridge.runCommands(pondId);
    // The folder: Main, in the pond's project. Never bypassPermissions, though the owner's default says so.
    expect(started[0]).toMatchObject({
      projectId: "proj1",
      spec: { main: true, agent: "claude", model: "claude-opus", permissionMode: "default", text: "Draft the outline" },
    });
    // A normal chat on the owner's Mac: a thread of theirs with a session behind it.
    const own = A.service.ownThreads();
    expect(own).toHaveLength(1);
    expect(own[0]!.thread.sessionId).toBe("n1");
    expect(A.host.notes).toContain("Aarav started this thread.");
    await B.service.refresh(pondId);
    const seen = (await B.service.threads(pondId))[0]!;
    expect(seen).toMatchObject({ title: "Outline", starterName: "Sibhi", requester: { requestId } });
    expect(seen.participants!.map((p) => p.name).sort()).toEqual(["Aarav", "Sibhi"]);
    expect(seen.sessionId).toBeUndefined();
    const ripples = (await A.service.view(pondId)).ripples;
    expect(ripples.some((r) => /started Outline/.test(r.text) && r.onBehalf?.name === "Aarav")).toBe(true);
  });

  it("the first message is attributed to the member", async () => {
    A.host.emit("event", {
      type: "message",
      sessionId: "n1",
      seq: 1,
      role: "user",
      kind: "user/text",
      payload: { text: "Draft the outline" },
      createdAt: new Date().toISOString(),
    } satisfies HostEvent);
    await A.bridge.flush();
    const threadId = A.service.ownThreads()[0]!.threadId;
    const events = (await B.service.readEvents(pondId, threadId, 0)).events;
    expect(events.find((e) => e.type === "user")).toMatchObject({ byName: "Aarav", text: "Draft the outline" });
  });

  it("a viewer cannot start one, on the wire or by hand", async () => {
    await expect(V.service.requestStart(pondId, { text: "hi", agent: "claude", model: "m" })).rejects.toThrow(
      "Viewers can’t start Ducks.",
    );
    await rawCommand(V, pondId, { kind: "start", threadId: "", text: "hi", agent: "claude", model: "m" });
    expect(await A.bridge.runCommands(pondId)).toEqual([
      expect.objectContaining({ ok: false, reason: "Viewers can’t start Ducks." }),
    ]);
    expect(started).toHaveLength(1);
  });

  it("only the owner's Mac answers a start; a member's Mac leaves it alone", async () => {
    await B.service.requestStart(pondId, { text: "more", agent: "codex", model: "gpt-x" });
    expect(await B.bridge.runCommands(pondId)).toEqual([]);
    await A.bridge.runCommands(pondId);
    expect(started[1]!.spec).toMatchObject({ agent: "codex", permissionMode: "default" });
  });

  it("a bad agent or model is refused, and the owner cannot ask their own Mac", async () => {
    await rawCommand(B, pondId, { kind: "start", threadId: "", text: "x", agent: "rm", model: "m" });
    expect(await A.bridge.runCommands(pondId)).toEqual([expect.objectContaining({ ok: false })]);
    await expect(A.service.requestStart(pondId, { text: "x", agent: "claude", model: "m" })).rejects.toThrow(
      /your own Mac/,
    );
  });

  it("a member may start at most ten an hour, then it opens again", async () => {
    const before = started.length;
    const accepted: boolean[] = [];
    for (let i = 0; i < START_PER_HOUR + 2; i++) {
      await rawCommand(
        B,
        pondId,
        { kind: "start", threadId: "", text: `t${i}`, agent: "claude", model: "m" },
        { at: clock.now },
      );
      const [o] = await A.bridge.runCommands(pondId);
      accepted.push(o!.ok);
    }
    // Two were already used above (one before, one more); each accepted one started.
    expect(accepted.filter(Boolean).length).toBe(START_PER_HOUR - 3);
    expect(started.length - before).toBe(START_PER_HOUR - 3);
    clock.now += 61 * 60_000;
    await rawCommand(
      B,
      pondId,
      { kind: "start", threadId: "", text: "later", agent: "claude", model: "m" },
      { at: clock.now },
    );
    expect((await A.bridge.runCommands(pondId))[0]).toMatchObject({ ok: true });
  });

  it("the Owner's own device starts a Duck at once: no approval, in the owner's own mode; a Member's starts as theirs", async () => {
    const before = started.length;
    const me = { id: A.service.me.id, name: "Sibhi", role: "owner" as const };
    // the queued ask a browser writes (rposts), applied by the Owner's Mac
    await A.service.applyMemberAct(pondId, me, {
      start: { requestId: "own-1", text: "Fix the build", agent: "claude", model: "claude-opus", title: "Build" },
    });
    expect(started).toHaveLength(before + 1);
    expect(started.at(-1)!.spec).toMatchObject({ main: true, text: "Fix the build", permissionMode: "default" });
    expect(((await A.service.view(pondId)).starts ?? []).map((s) => s.requestId)).not.toContain("own-1");
    expect(A.host.notes).not.toContain("Sibhi started this thread.");
    // the signed command form (tcmds) does the same
    await rawCommand(
      A,
      pondId,
      { kind: "start", threadId: "", text: "And lint", agent: "codex", model: "gpt-x" },
      { at: clock.now },
    );
    expect(await A.bridge.runCommands(pondId)).toEqual([expect.objectContaining({ ok: true, kind: "start" })]);
    expect(started).toHaveLength(before + 2);
    expect(started.at(-1)!.spec).toMatchObject({ agent: "codex", text: "And lint" });
    // a Member's identical ask starts at once under `members`, as theirs
    await A.service.applyMemberAct(
      pondId,
      { id: B.service.me.id, name: "Aarav", role: "member" },
      { start: { requestId: "m-1", text: "Mine", agent: "claude", model: "m" } },
    );
    expect(started).toHaveLength(before + 3);
    expect(((await A.service.view(pondId)).starts ?? []).map((s) => s.requestId)).not.toContain("m-1");
    // a Viewer's is dropped
    await A.service.applyMemberAct(
      pondId,
      { id: V.service.me.id, name: "Vera", role: "viewer" },
      { start: { requestId: "v-1", text: "No", agent: "claude", model: "m" } },
    );
    expect(((await A.service.view(pondId)).starts ?? []).map((s) => s.requestId)).not.toContain("v-1");
    expect(started).toHaveLength(before + 3);
  });
});

// The start answer per Pond kind for a Member and a Viewer (spec 22; the Owner's cases are in mount.test.ts). Today's real
// path is the Member's signed `start` ask, `FlotillaService.requestStart`: it is accepted or refused by the Pond policy.
describe("start answers: a Member's or Viewer's ask, as requestStart answers it today", () => {
  interface Case {
    name: string;
    pond: { kind: string; remote: boolean; role: string; startDucks?: "room" | "members" };
    answer: { may: boolean; runsOn: string | null; refusal: null | { reason: string; sentence: string } };
  }
  const cases = (
    JSON.parse(fs.readFileSync(new URL("../native/fixtures/start-answers.json", import.meta.url), "utf8")) as {
      cases: Case[];
    }
  ).cases.filter((c) => c.pond.role !== "owner");

  /** What the daemon says today, in the fixture's words: a refusal's reason is named from the sentence it threw. */
  async function ask(c: Case) {
    const A = mac("Owner");
    const B = mac("Person");
    const created = await A.service.createPond({
      name: "Notes",
      projectId: "proj1",
      ...(c.pond.remote ? { gitRemote: "git@github.com:a/b.git" } : {}),
    });
    await A.service.setPolicy(created.id, { reachDucks: "direct", startDucks: c.pond.startDucks ?? "room" });
    await admitMember(A.service, B.service, created.id, c.pond.role as "member" | "viewer");
    await B.service.refresh(created.id);
    try {
      await B.service.requestStart(created.id, { text: "hi", agent: "claude", model: "m" });
      return { may: true, runsOn: "owner", refusal: null };
    } catch (error) {
      const sentence = (error as Error).message;
      const reason = sentence === START_FROM_ROOM ? "policy" : /viewer/i.test(sentence) ? "viewer" : "other";
      return { may: false, runsOn: null, refusal: { reason, sentence } };
    }
  }

  for (const c of cases) {
    it(`${c.name}: ${c.answer.may ? "may, on the owner's Mac" : "refused with its reason"}`, async () => {
      expect(await ask(c)).toEqual({ may: c.answer.may, runsOn: c.answer.runsOn, refusal: c.answer.refusal });
    });
  }
});

describe("a member changes a waiting message (21.12b)", () => {
  let A: Mac;
  let B: Mac;
  let D: Mac;
  let pondId = "";
  let threadId = "";
  beforeAll(async () => {
    A = mac("Sibhi");
    B = mac("Asha");
    D = mac("Ravi");
    pondId = (await A.service.createPond({ name: "Green", projectId: "proj-Green" })).id;
    for (const m of [B, D]) {
      await admitMember(A.service, m.service, pondId, "member");
      await allowOwnDucks(A.service, pondId, m.service);
    }
    A.host.sessions.set("s1", session("s1"));
    threadId = (await A.bridge.share(pondId, "s1")).id;
    A.host.waiting = [
      { id: "qa", author: { id: B.service.me.id, name: "Asha" } },
      { id: "qr", author: { id: D.service.me.id, name: "Ravi" } },
      { id: "qo" },
    ];
  });

  it("a Member's withdraw reaches the host as that Member, and so do edit and send now", async () => {
    await B.service.sendCommandTo(pondId, threadId, { kind: "withdraw", queuedId: "qa" });
    expect(await A.bridge.runCommands(pondId)).toEqual([expect.objectContaining({ ok: true, kind: "withdraw" })]);
    const me = { id: B.service.me.id, name: B.service.me.name, kind: "person" };
    expect(A.host.queueLog).toEqual([{ call: "remove", queuedId: "qa", by: me }]);
    await B.service.sendCommandTo(pondId, threadId, { kind: "edit-queued", queuedId: "qa", text: "new words" });
    await B.service.sendCommandTo(pondId, threadId, { kind: "steer-queued", queuedId: "qa" });
    await A.bridge.runCommands(pondId);
    expect(A.host.queueLog.slice(1)).toEqual([
      { call: "edit", queuedId: "qa", text: "new words", by: me },
      { call: "steer", queuedId: "qa", by: me },
    ]);
    A.host.queueLog.length = 0;
  });

  it("a Member cannot change someone else's waiting message, nor the Owner's", async () => {
    for (const queuedId of ["qr", "qo"]) {
      await B.service.sendCommandTo(pondId, threadId, { kind: "withdraw", queuedId });
      expect(await A.bridge.runCommands(pondId)).toEqual([
        expect.objectContaining({ ok: false, reason: "Only the sender or the Owner can change a queued message." }),
      ]);
    }
    expect(A.host.queueLog).toEqual([]);
  });

  it("an unknown id is refused", async () => {
    await B.service.sendCommandTo(pondId, threadId, { kind: "withdraw", queuedId: "nope" });
    expect(await A.bridge.runCommands(pondId)).toEqual([
      expect.objectContaining({ ok: false, reason: "That message is no longer waiting." }),
    ]);
    expect(A.host.queueLog).toEqual([]);
  });

  it("the Owner changes any waiting message, as the owner", async () => {
    // The Owner's browser is a device of the Owner: a hand-signed command stands in for it.
    await rawCommand(A, pondId, { kind: "withdraw", threadId, queuedId: "qr" });
    expect(await A.bridge.runCommands(pondId)).toEqual([expect.objectContaining({ ok: true, kind: "withdraw" })]);
    expect(A.host.queueLog).toEqual([
      { call: "remove", queuedId: "qr", by: expect.objectContaining({ kind: "owner" }) },
    ]);
  });
});
