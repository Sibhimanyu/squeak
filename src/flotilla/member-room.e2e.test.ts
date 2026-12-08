// Member Room parity, end to end over one FakeRtdb: an Owner's Mac (a real Room, Tasks and store) publishes cards, the Shelf and
// refusals; a Member's Mac reads the same Room, decides on a card, and is told how the decision stood. Temp dirs only; the
// clock is real where a test measures how fast the Member hears (never the live daemon's ports, launchd or pmset).
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { FakeRtdb } from "../remote/fake-rtdb.js";
import { RtdbRest } from "../remote/rtdb-rest.js";
import { Room } from "../native/room.js";
import type { DecidePorts } from "../native/room-task-decide.js";
import { RoomTasks } from "../native/room-tasks.js";
import { RoomView } from "../native/room-view.js";
import { NativeStore } from "../native/store.js";
import type { SessionRow } from "../native/types.js";
import { cardDocOf, readRoomTaskDoc, type WorkCardDoc } from "../shared/room-documents.js";
import { admitMember } from "./admit-member.test-fixture.js";
import { named } from "./named-account.test-fixture.js";
import type { FlotillaBridge } from "./bridge.js";
import { FlotillaRoutes } from "./mount.js";
import { FlotillaService } from "./service.js";
import { RoomSync } from "./room-sync.js";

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

const tmp = (prefix: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};

function mac(name: string) {
  const dir = tmp("member-room-");
  const service = new FlotillaService({
    store: new RtdbRest(url),
    supportDir: dir,
    account: named(name),
    nest: name + "-mac",
  });
  return { dir, service };
}
type Mac = ReturnType<typeof mac>;

function ownerHost(service: FlotillaService) {
  const store = new NativeStore(":memory:");
  const folder = tmp("member-room-folder-");
  const project = store.createProject({ name: "site", rootPath: folder, defaultBranch: "main", kind: "folder" });
  const room = new Room({ store, ownerName: () => "Sibhi" });
  const ports: DecidePorts = {};
  const tasks = new RoomTasks({
    store,
    room,
    settings: () => ({ askBeforeStarting: true, maxWorkingDucks: 4 }),
    send: async () => undefined,
    newThread: async () => ({}) as SessionRow,
    call: async () => '{"task":false,"title":"","text":"","carries":[]}',
    enabled: () => false,
    decisionPorts: () => ports,
  });
  const sync = new RoomSync({ service, room, tasks, store, debounceMs: 1 });
  sync.start();
  tasks.attach(room as never);
  ports.respond = (id, input) => {
    store.resolveRequest(id, input as never);
    return null;
  };
  return { store, project, folder, room, tasks, sync };
}

function memberSync(who: Mac) {
  const store = new NativeStore(":memory:");
  const room = new Room({ store });
  const tasks = new RoomTasks({
    store,
    room,
    settings: () => ({ askBeforeStarting: true, maxWorkingDucks: 4 }),
    send: async () => undefined,
    newThread: async () => ({}) as SessionRow,
    enabled: () => false,
  });
  return new RoomSync({
    service: who.service,
    room,
    tasks,
    store,
    debounceMs: 1,
    decisionsFile: path.join(who.dir, "flotilla", "member-decisions.json"),
  });
}

const said = <T extends { author: { name: string } }>(posts: T[]): T[] =>
  posts.filter((p) => p.author.name !== "Squeak");

describe("Member Room parity", () => {
  let A: Mac;
  let B: Mac;
  let pondId = "";
  let host: ReturnType<typeof ownerHost>;
  let bSync: RoomSync;
  let chat1 = "";
  let chat2 = "";

  const apply = async () => {
    await A.service.pass(pondId);
    await host.sync.idle();
    await host.sync.publish(pondId);
  };
  const ask = (chat: string, question: string) =>
    host.store.createRequest(chat, "question", {
      toolName: "AskUserQuestion",
      input: { questions: [{ question, options: [{ label: "3000" }, { label: "4000" }] }] },
    });
  const seed = (id: string, chat: string, extra: Record<string, unknown> = {}) => {
    const now = Date.now();
    host.store.saveRoomTask({
      id,
      projectId: host.project.id,
      messageId: `p-${id}`,
      updatedAt: now,
      data: JSON.stringify({
        id,
        messageId: `p-${id}`,
        text: `Job ${id}`,
        title: `Job ${id}`,
        state: "working",
        discussion: [],
        createdAt: now - 60_000,
        updatedAt: now,
        handedTo: { sessionId: chat, title: "Pip", newThread: false },
        ...extra,
      }),
    });
  };
  const chatFor = (title: string) =>
    host.store.createSession({
      cwd: host.folder,
      agent: "claude",
      model: "m",
      permissionMode: "default",
      title,
    }).id;
  const memberCards = async () => new Map((await bSync.page(pondId)).tasks.map((t) => [t.id, t.card]));
  const ownerCards = () =>
    new Map(host.tasks.list(host.project.id, { from: 0, to: Infinity }).map((t) => [t.id, t.card as WorkCardDoc]));

  beforeAll(async () => {
    A = mac("Sibhi");
    B = mac("Aarav");
    host = ownerHost(A.service);
    pondId = (await A.service.createPond({ name: "Parity", projectId: host.project.id })).id;
    await admitMember(A.service, B.service, pondId, "member");
    await B.service.refresh(pondId);
    bSync = memberSync(B);
    bSync.start();
    chat1 = chatFor("Pip");
    chat2 = chatFor("Pip");
  });

  it("(a) a Member's page shows the Owner's cards, settled ones with their outcome text, and the same messages", async () => {
    const q = ask(chat1, "Which port?");
    seed("t-open", chat1);
    seed("t-done", chatFor("Cleo"), {
      state: "done",
      result: "Notarised the build. Then shipped it.",
      summary: "Notarised the build. Then shipped it.",
    });
    host.room.personPost(host.project.id, "Shall we start?");
    host.room.personPost(host.project.id, "Yes, the footer first.");
    await apply();
    await host.sync.publish(pondId);

    const owner = ownerCards();
    const member = await memberCards();
    expect(owner.get("t-open")!.status).toBe("asking");
    expect(owner.get("t-done")!.settled).toBe(true);
    expect(owner.get("t-done")!.outcomeText).toBe("Notarised the build.");
    for (const id of ["t-open", "t-done"]) {
      expect(member.get(id)).toEqual(cardDocOf(owner.get(id)));
      expect(member.get(id)!.duck.sessionId).toBe("");
    }
    expect(member.get("t-done")).toMatchObject({ settled: true, outcomeText: "Notarised the build." });
    expect(member.get("t-open")!.moment).toMatchObject({ kind: "question", requestId: q.id });

    const ownerPosts = new RoomView({ store: host.store, room: host.room, tasks: host.tasks })
      .read(host.project.id)
      .rows.filter((r) => r.authorKind === "person")
      .map((r) => r.id);
    expect(ownerPosts).toHaveLength(2);
    const memberPosts = said((await bSync.page(pondId)).posts).map((p) => p.id);
    expect(memberPosts).toEqual(ownerPosts);
  });

  it("(b) a Member's decision lands: pending at first, then applied with the stamp on the card", async () => {
    const q = ask(chat1, "Which port now?");
    await apply();
    const sent = await bSync.decide(pondId, "t-open", {
      action: "answer",
      requestId: q.id,
      choice: "3000",
      key: "key-b-0001",
    });
    expect(sent.decision).toMatchObject({ key: "key-b-0001", taskId: "t-open", action: "answer", state: "pending" });
    expect(sent.decision.line).toBe("Sent. Waiting for Sibhi's Mac.");
    expect((await bSync.page(pondId)).decisions).toEqual([expect.objectContaining({ state: "pending" })]);

    await apply();
    const page = await bSync.page(pondId);
    expect(page.decisions).toEqual([expect.objectContaining({ key: "key-b-0001", state: "applied" })]);
    const stamps = page.tasks.find((t) => t.id === "t-open")!.card!.decisions;
    expect(stamps).toEqual([
      expect.objectContaining({ kind: "answer", choice: "3000", by: { id: B.service.me.id, name: "Aarav" } }),
    ]);
  });

  it("(c) a refused decision shows refused with the reason on the Member's stream within 1 s of the Owner's pass", async () => {
    const q = ask(chat1, "Which database?");
    await apply();
    // The Owner answers the question at their Mac; the Member's answer to it, sent after, can only be refused.
    await host.tasks.act(host.project.id, "t-open", { action: "answer", requestId: q.id, choice: "3000" });

    // The Member's Room stream is open (a fake connection), as the Mac holds it.
    const routes = new FlotillaRoutes({
      service: B.service,
      bridge: {} as FlotillaBridge,
      remoteOf: async () => null,
      startOwn: async () => ({ sessionId: "x" }),
      roomSync: bSync,
    });
    const written: string[] = [];
    const req = new EventEmitter();
    const open = routes.handle({
      req: req as never,
      res: { writeHead: () => undefined, write: (s: string) => void written.push(s) } as never,
      method: "GET",
      parts: ["ponds", pondId, "room", "stream"],
      url: new URL(`http://x/native/ponds/${pondId}/room/stream`),
      body: async () => ({}),
      json: () => undefined,
    });
    for (let i = 0; i < 300 && !written.join("").includes("event: owner"); i++)
      await new Promise((r) => setTimeout(r, 10));
    expect(written.join("")).toContain("event: hello");
    await bSync.decide(pondId, "t-open", { action: "answer", requestId: q.id, choice: "4000", key: "key-c-0001" });

    // The Owner's Mac applies it (refuses it) and publishes; time starts when the refusal is in the cloud.
    const inCloud = async (): Promise<boolean> =>
      (await A.service.roomPort(pondId).list("rtasks")).some(
        (d) => d.id === "t-open" && readRoomTaskDoc(d.value)?.refusals?.some((r) => r.key === "key-c-0001"),
      );
    await A.service.pass(pondId);
    while (!(await inCloud())) await new Promise((r) => setTimeout(r, 5));
    const landed = Date.now();
    // The cloud's notices reach the Member: first the echoes of the Member's own thread-event writes still pending (the
    // service remembers one per write and swallows that many notices, whatever their content), then the Owner's rtasks
    // write. Delivered exactly in that order and count, so which notice is the Owner's is not left to chance.
    const pending = (B.service as unknown as { echoes: Map<string, number[]> }).echoes.get(pondId)?.length ?? 0;
    for (let i = 0; i < pending; i++) B.service.onNotice(pondId, "stream");
    B.service.onNotice(pondId, "stream");
    while (!written.join("").includes('"state":"refused"') && Date.now() - landed < 5000) {
      await new Promise((r) => setTimeout(r, 10));
    }
    const took = Date.now() - landed;
    req.emit("close");
    await open;

    const text = written.join("");
    expect(text).toContain("event: decision");
    expect(text).toContain('"state":"refused"');
    expect(text).toContain("Already answered by Sibhi");
    expect(took).toBeLessThan(1000);

    const page = await bSync.page(pondId);
    expect(page.decisions!.find((d) => d.key === "key-c-0001")).toMatchObject({
      state: "refused",
      line: "Already answered by Sibhi",
    });
    const doc = page.tasks.find((t) => t.id === "t-open")!;
    expect(doc.refusals).toEqual([
      expect.objectContaining({
        key: "key-c-0001",
        action: "answer",
        reason: "Already answered by Sibhi",
        by: { id: B.service.me.id, name: "Aarav" },
      }),
    ]);
    // The Owner's own Task keeps it too (persisted), and the doc on the wire reads back the same.
    expect(host.tasks.get("t-open")!.task.refusals).toHaveLength(1);
    const [raw] = (await A.service.roomPort(pondId).list("rtasks")).filter((d) => d.id === "t-open");
    expect(readRoomTaskDoc(raw!.value)!.refusals).toHaveLength(1);
  });

  it("a decision that could not be written to the cloud is failed, with a line to try again", async () => {
    const real = B.service.roomPort.bind(B.service);
    const spy = vi
      .spyOn(B.service, "roomPort")
      .mockImplementation((id: string) => ({ ...real(id), put: () => Promise.reject(new Error("offline")) }));
    try {
      await expect(bSync.decide(pondId, "t-open", { action: "retry", key: "key-f-0001" })).rejects.toThrow("offline");
    } finally {
      spy.mockRestore();
    }
    const page = await bSync.page(pondId);
    expect(page.decisions!.find((d) => d.key === "key-f-0001")).toMatchObject({
      state: "failed",
      line: "Couldn't send. Try again.",
    });
  });

  it("(d) an absorbed post never appears on the Member's page", async () => {
    const kept = host.room.personPost(host.project.id, "stays a message");
    const replaced = host.room.personPost(host.project.id, "a card replaces this");
    await host.sync.publish(pondId);
    expect(said((await bSync.page(pondId)).posts).map((p) => p.id)).toEqual(
      expect.arrayContaining([kept.id, replaced.id]),
    );
    host.store.absorbRoomPosts("t-open", [replaced.id]);
    await host.sync.publish(pondId);
    const ids = said((await bSync.page(pondId)).posts).map((p) => p.id);
    expect(ids).toContain(kept.id);
    expect(ids).not.toContain(replaced.id);
  });

  it("(e) the Member's away list carries the open question with its request", async () => {
    const q = ask(chat2, "Deploy to staging?");
    seed("t-away", chat2);
    await apply();
    const away = await bSync.away(pondId, 0);
    const need = away.items.find((i) => i.id === "need:t-away");
    expect(need).toMatchObject({
      kind: "needs-you",
      text: `${ownerCards().get("t-away")!.duck.name} has a question · Job t-away`,
      requestId: q.id,
      action: "answer",
      cardId: "t-away",
    });
    expect(need).not.toHaveProperty("sessionId");
  });
});
