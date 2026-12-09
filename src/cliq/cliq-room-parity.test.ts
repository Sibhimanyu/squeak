import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import Database from "better-sqlite3";
import { afterEach, expect, it } from "vitest";

import { MirrorStore } from "../mirror/mirror-store.js";
import type { MirrorMessage } from "../mirror/mirror-types.js";
import { duckThreadPort } from "../native/duck-thread-port.js";
import { SessionHost } from "../native/host.js";
import { Room } from "../native/room.js";
import { RoomTasks } from "../native/room-tasks.js";
import { NativeStore } from "../native/store.js";
import { DEFAULT_POLICY } from "../shared/pond-policy.js";
import { handleMirrorTap, startCliqMirror } from "./cliq-mirror.js";
import { cliqTarget } from "./cliq-mirror-adapter.js";

const OWNER = "9001";
const CHAT = "CT_1";
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const clean of cleanups.splice(0).reverse()) clean();
});

function rig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cliq-room-parity-"));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new NativeStore(":memory:");
  cleanups.push(() => store.close());
  const db = new Database(":memory:");
  cleanups.push(() => db.close());
  const pond = store.createProject({ name: "App", rootPath: dir, defaultBranch: "main", kind: "folder" }).id;
  const delivered: Array<{ sessionId: string; text: string }> = [];
  const room = new Room({
    store,
    ownerName: () => "Sam",
    deliver: async (sessionId, text) => void delivered.push({ sessionId, text }),
  });
  const host = new SessionHost({
    store,
    runnerFactory: () => {
      throw new Error("The parity tests do not start agent runners.");
    },
  });
  const chat = (title: string) =>
    store.createSession({
      title,
      cwd: dir,
      agent: "claude",
      model: "test",
      permissionMode: "default",
    });
  const duck = (name: string) => {
    const session = chat(name);
    const duck = store.createDuck({ projectId: pond, name });
    store.attachSessionToDuck(duck.id, session.id);
    return session;
  };
  const tasks = new RoomTasks({
    store,
    room,
    enabled: () => false,
    settings: () => ({ askBeforeStarting: false, maxWorkingDucks: 4 }),
    send: async (sessionId, text) => void delivered.push({ sessionId, text }),
    newThread: async (_pond, _task, title) => chat(title),
    call: async () => '{"task":false,"title":"","text":"","carries":[]}',
  });
  cleanups.push(tasks.attach(host));
  const mirrorStore = new MirrorStore(db);
  mirrorStore.setBinding({ pondId: pond, platform: "cliq", target: cliqTarget("squeakpond", CHAT), enabled: true });
  const posts: MirrorMessage[] = [];
  const edits: Array<{ id: string; msg: MirrorMessage }> = [];
  const running = startCliqMirror({
    env: {
      webhookUrl: "https://cliq.zoho.in/api/v2/bots/squeakbot/message?zapikey=example",
      secret: "s".repeat(64),
      ownerId: OWNER,
    },
    room,
    feed: { store, turnsOf: (id) => room.turnsOf(id) },
    store: mirrorStore,
    postById: (id) => store.roomPostById(id),
    adapter: {
      platform: "cliq",
      capabilities: { edit: true, customSender: true, threads: true },
      post: async (_target, msg) => `${1000 + posts.push(msg)}_1`,
      edit: async (_target, id, msg) => {
        edits.push({ id, msg });
        return true;
      },
    },
    members: {
      memberOf: (_pond, account) =>
        account === "owner"
          ? { memberId: "owner", role: "owner" }
          : account === "acct-asha"
            ? { memberId: "m-asha", role: "member" }
            : null,
      policyOf: () => DEFAULT_POLICY,
    },
    tasks,
    taskCards: { watch: tasks.workShell.reader.watch, card: (id) => tasks.cardOf(id) },
    duckThreads: duckThreadPort({ store, room, host }),
  })!;
  cleanups.push(running.stop);
  return { pond, room, tasks, duck, delivered, posts, edits, running, host };
}

it("shows the Room's Pond membership line in Cliq as Squeak", async () => {
  const t = rig();
  const row = t.room.post({
    id: "ln-member-joined",
    projectId: t.pond,
    author: { kind: "squeak", name: "Squeak" },
    level: "room",
    kind: "message",
    text: "Asha joined the Pond.",
  });
  await t.running.mirror.idle();
  expect(t.posts).toMatchObject([
    {
      postId: row.id,
      text: row.text,
      sender: { kind: "room", name: "Squeak" },
    },
  ]);
});

it("delivers a typed Cliq mention to the named Duck", () => {
  const t = rig();
  t.duck("Reed");
  const pip = t.duck("Pip");
  expect(
    t.running.service.receive({
      chatId: CHAT,
      messageId: "2000_1",
      userId: OWNER,
      orgId: "org1",
      name: "Sam",
      text: "@Pip is the build ready?",
    }),
  ).toMatchObject({ ok: true });
  expect(t.delivered).toEqual([
    {
      sessionId: pip.id,
      text: "[Room] Sam mentioned you:\n@Pip is the build ready?",
    },
  ]);
});

it("a Room make-it-a-task phrase puts the Duck's new Task in Cliq", async () => {
  const t = rig();
  const local = t.room.personPost(t.pond, "make it a task: fix the timer drift");
  const task = t.tasks.list(t.pond).find((item) => item.messageId === local.id);
  expect(task).toBeDefined();
  await t.tasks.routed(task!.id);
  await t.tasks.idle();
  await t.running.mirror.idle();
  expect(t.posts).toContainEqual(
    expect.objectContaining({
      postId: `task:${task!.id}`,
      text: `On it: ${task!.title}`,
      sender: expect.objectContaining({ kind: "duck" }),
    }),
  );
});

it("a linked Member's make-it-a-task phrase in Cliq creates a Task from that Room message", async () => {
  const t = rig();
  const result = t.running.service.receive({
    chatId: CHAT,
    messageId: "2000_2",
    userId: "9002",
    accountId: "acct-asha",
    orgId: "org1",
    name: "Asha",
    text: "make it a task: fix the timer drift",
  });
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  await t.tasks.idle();
  await t.running.mirror.idle();
  expect(t.tasks.list(t.pond)).toMatchObject([{ messageId: result.postId, text: "fix the timer drift" }]);
});

it("a Duck-thread question appears in Cliq and a choice on that card answers the host's question", async () => {
  const t = rig();
  const pip = t.duck("Pip");
  const question = "Which database?";
  const pending = t.host.requestApproval(pip.id, "question", {
    input: { questions: [{ question, options: [{ label: "SQLite" }, { label: "Postgres" }] }] },
  });

  await t.running.mirror.idle();
  const index = t.posts.findIndex((post) => post.buttons?.some(({ label }) => label === "Postgres"));
  expect(index).toBeGreaterThan(0);
  const card = t.posts[index]!;
  expect(card.text).toContain(question);
  expect(card.thread?.rootExternalId).toBe("1001_1");

  const choice = card.buttons!.find(({ label }) => label === "Postgres")!;
  const messageId = `${1001 + index}_1`;
  expect(
    await handleMirrorTap(t.running, {
      kind: "tap",
      recordId: "choice-1",
      messageId,
      key: choice.key,
      orgId: "org1",
      userId: OWNER,
    }),
  ).toEqual({ ok: true, status: "acted" });
  await expect(pending).resolves.toMatchObject({ decision: "allow", answers: { [question]: "Postgres" } });
  await t.running.mirror.idle();
  expect(t.edits).toContainEqual(
    expect.objectContaining({
      id: messageId,
      msg: expect.objectContaining({ text: "Answered: Postgres" }),
    }),
  );
});
