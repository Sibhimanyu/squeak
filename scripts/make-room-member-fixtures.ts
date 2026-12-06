/**
 * Regenerate the Mac client's fixtures of a Member's Room (macos/Tests/SqueakMacCoreTests/Fixtures/ponds/room-member-*):
 * an owner's Mac that publishes its Room and Tasks (`src/flotilla/room-sync.ts`) and a member's Mac behind a real
 * NativeServer with the Flotilla routes mounted, over an in-memory Realtime Database. The Swift tests decode exactly these
 * answers through RoomClient (the page, a queued post, the stream). Run after changing the Room documents or the routes:
 *
 *   npx tsx scripts/make-room-member-fixtures.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { admitMember } from "../src/flotilla/admit-member.test-fixture.js";
import { FlotillaBridge } from "../src/flotilla/bridge.js";
import { hostPortFor } from "../src/flotilla/index.js";
import { FlotillaRoutes } from "../src/flotilla/mount.js";
import { RoomSync } from "../src/flotilla/room-sync.js";
import { FlotillaService } from "../src/flotilla/service.js";
import { PRESENCE_MS } from "../src/flotilla/types.js";
import { Room } from "../src/native/room.js";
import { RoomTasks } from "../src/native/room-tasks.js";
import { named } from "../src/flotilla/named-account.test-fixture.js";
import { composeForTest } from "../src/test-support/compose.js";
import { NativeStore } from "../src/native/store.js";
import type { Runner, RunnerHooks, SessionRow } from "../src/native/types.js";
import { FakeRtdb } from "../src/remote/fake-rtdb.js";
import { RtdbRest } from "../src/remote/rtdb-rest.js";

const out = path.resolve("macos/Tests/SqueakMacCoreTests/Fixtures/ponds");
fs.mkdirSync(out, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "room-fixtures-"));
const clock = { now: Date.now() };

const rtdb = new FakeRtdb();
const dbUrl = await rtdb.start();

// The live-connection word on whether the owner's Mac is running (a Member's page says "offline" only when it is told).
const ownerLive = { id: "", up: true };
const service = (name: string, nest: string, presenceOf = false) =>
  new FlotillaService({
    ...(presenceOf ? { presenceOf: async () => [{ memberId: ownerLive.id, online: ownerLive.up }] } : {}),
    store: new RtdbRest(dbUrl),
    supportDir: fs.mkdtempSync(path.join(tmp, `${name}-`)),
    account: named(name),
    nest,
    now: () => clock.now,
  });

const store = new NativeStore(":memory:");
const folder = fs.mkdtempSync(path.join(tmp, "folder-"));
const project = store.createProject({ name: "Orchard", rootPath: folder, defaultBranch: "main", kind: "folder" });
const room = new Room({ store, ownerName: () => "Sibhi", now: () => clock.now });
const jobs = new RoomTasks({
  store,
  room,
  send: async () => undefined,
  newThread: async () => ({}) as SessionRow,
  call: async () => '{"job":false,"text":""}',
  enabled: () => false,
  settings: () => ({ askBeforeStarting: true, maxWorkingDucks: 4 }),
  now: () => clock.now,
});
const A = service("Sibhi", "Sibhi's Mac");
const B = service("Aarav", "Aarav's Mac", true);
ownerLive.id = A.me.id;
const ownerSync = new RoomSync({ service: A, room, tasks: jobs, store, now: () => clock.now, debounceMs: 1 });

// The member's Mac: a real server with the pond routes and its own (unused) Room.
const mStore = new NativeStore(":memory:");
const tokenPath = path.join(tmp, "token");
// The graph is the daemon's own (`composeNative`); the pond routes mount once they exist, since they need its host.
let routes: FlotillaRoutes | undefined;
const graph = composeForTest({
  store: mStore,
  dir: tmp,
  tokenPath,
  routines: false,
  workspaces: { workspacesRoot: path.join(tmp, "ws") },
  host: {
    runnerFactory: (_s, h: RunnerHooks): Runner => ({
      canSteer: false,
      send: async () => h.onStatus("working"),
      steer: async () => false,
      interrupt: async () => {},
      setPermissionMode: async () => {},
      close: async () => {},
    }),
  },
  flotillaMount: { handle: (ctx) => routes!.handle(ctx) },
});
const mHost = graph.host;
const mRoom = new Room({ store: mStore, now: () => clock.now });
const mJobs = new RoomTasks({
  store: mStore,
  room: mRoom,
  send: async () => undefined,
  newThread: async () => ({}) as SessionRow,
  enabled: () => false,
});
const memberSync = new RoomSync({ service: B, room: mRoom, tasks: mJobs, store: mStore, now: () => clock.now });
memberSync.start();
const bridge = new FlotillaBridge(B, hostPortFor({ host: mHost, store: mStore, tools: {} as never }), {
  flushMs: 60_000,
});
routes = new FlotillaRoutes({
  service: B,
  bridge,
  remoteOf: async () => null,
  startOwn: async () => {
    throw new Error("unused");
  },
  roomSync: memberSync,
  heartbeatMs: 50,
});
const server = graph.server;
const port = await server.start();
const token = fs.readFileSync(tokenPath, "utf8").trim();
const call = async (method: string, url: string, body?: unknown) => {
  const res = await fetch(`http://127.0.0.1:${port}${url}`, {
    method,
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), "x-squeak-token": token },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
};
const save = (name: string, r: { status: number; json: unknown }, expect: number): void => {
  if (r.status !== expect) throw new Error(`${name}: wanted ${expect}, got ${r.status} ${JSON.stringify(r.json)}`);
  fs.writeFileSync(path.join(out, `${name}.json`), JSON.stringify(r.json, null, 2) + "\n");
};

const pondId = (await A.createPond({ name: "Orchard", projectId: project.id })).id;
await admitMember(A, B, pondId, "member");
// The Pond's own lines ("made the pond", "joined") are the Room's, not what these fixtures are about: the sync starts after them.
ownerSync.start();

// The Room: a person's message, a Duck's, a Task.
room.personPost(project.id, "Shall we start with the irrigation timer?");
room.post({
  projectId: project.id,
  author: { kind: "agent", id: "sess-1", name: "Maple" },
  sessionId: "sess-1",
  kind: "message",
  text: "On it: reading the timer first.",
});
const msg = room.personPost(project.id, "Please make the timer respect the weather");
jobs.fromMessage(project.id, msg.id);
await ownerSync.idle();

// The owner's Mac runs: a member's post is applied at once.
await A.setPresence(pondId, {});
save("room-member-page", await call("GET", `/native/ponds/${pondId}/room`), 200);
save("room-member-post", await call("POST", `/native/ponds/${pondId}/room`, { text: "Fine by me." }), 202);
await A.pass(pondId);
await ownerSync.idle();

// The owner's Mac goes away: the page says so, and a post waits.
clock.now += PRESENCE_MS + 60_000;
ownerLive.up = false;
// The page is read before the waiting post is sent: a Member's own post is numbered by the cloud as soon as it is written.
save("room-member-page-offline", await call("GET", `/native/ponds/${pondId}/room?limit=3`), 200);

// The stream: hello, the owner's state, then what is new (the owner returns and applies the waiting post).
const controller = new AbortController();
const res = await fetch(`http://127.0.0.1:${port}/native/ponds/${pondId}/room/stream`, {
  headers: { "x-squeak-token": token },
  signal: controller.signal,
});
let seen = "";
const reader = res.body!.getReader();
const decode = new TextDecoder();
const pump = (async () => {
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      seen += decode.decode(value);
    }
  } catch {
    // aborted
  }
})();
await new Promise((r) => setTimeout(r, 300));
// A Member's post sent while the owner is away: the stream, already open, brings it as the next post.
save("room-member-post-offline", await call("POST", `/native/ponds/${pondId}/room`, { text: "Anyone there?" }), 202);
await new Promise((r) => setTimeout(r, 600));
ownerLive.up = true;
await A.setPresence(pondId, {});
await A.pass(pondId);
await ownerSync.idle();
await B.pass(pondId);
await new Promise((r) => setTimeout(r, 600));
controller.abort();
await pump;
fs.writeFileSync(path.join(out, "room-member-stream.txt"), seen.replace(/^: ping\n\n/gm, ""));

// A Member makes a Task from a message: it is queued for the owner's Mac, which makes it wait for the owner's approval
// (the Member's start permission is off by default); the Member's page then says so.
const ask = room.personPost(project.id, "Could the timer also log each run?");
await ownerSync.idle();
save("room-member-task-queued", await call("POST", `/native/ponds/${pondId}/room/tasks`, { messageId: ask.id }), 202);
await A.pass(pondId);
await ownerSync.idle();
// `room-member-page-approval.json` is kept by hand: an Owner's Mac no longer holds a Member's Task for approval, but an older
// Owner's Mac still does, and the Member's page then says `needsApproval`. The Mac reads that shape, so it keeps its fixture.
await call("GET", `/native/ponds/${pondId}/room?limit=2`);

// A Duck's spec+plan card (with its detail) and a done line with a canvas card reach the Member; the Member comments on the
// card through the same inbox, with `replyTo`, and the Owner's Mac applies it as a reply.
const plan = room.post({
  projectId: project.id,
  author: { kind: "agent", id: "sess-1", name: "Maple" },
  sessionId: "sess-1",
  kind: "plan",
  text: "Plan: weather-aware timer",
  detail: "Spec: skip a run when rain is forecast.\nPlan: 1. read the forecast 2. gate the run",
});
room.post({
  projectId: project.id,
  author: { kind: "agent", id: "sess-1", name: "Maple" },
  sessionId: "sess-1",
  kind: "done",
  text: "Done: timer reads the forecast",
  canvases: [
    {
      id: "c0ffee",
      path: "/Users/owner/orchard/canvases/timer",
      slug: "timer",
      title: "Timer sketch",
      kind: "deck",
      artboards: 3,
    },
  ],
});
await ownerSync.idle();
await A.setPresence(pondId, {});
save(
  "room-member-comment-queued",
  await call("POST", `/native/ponds/${pondId}/room`, { text: "Keep the manual override.", replyTo: plan.id }),
  202,
);
await A.pass(pondId);
await ownerSync.idle();
save("room-member-page-plan", await call("GET", `/native/ponds/${pondId}/room?limit=4`), 200);

// Member Room parity: a Task with its work card (an open question, and a settled one with its outcome), the Shelf, the Member's
// decisions (one applied and stamped, one refused with its reason) and the Member's own away list.
const seedTask = (id: string, chatId: string, extra: Record<string, unknown>): void => {
  store.saveRoomTask({
    id,
    projectId: project.id,
    messageId: `p-${id}`,
    updatedAt: clock.now,
    data: JSON.stringify({
      id,
      messageId: `p-${id}`,
      text: `Job ${id}`,
      title: `Job ${id}`,
      state: "working",
      discussion: [],
      createdAt: clock.now - 120_000,
      updatedAt: clock.now,
      handedTo: { sessionId: chatId, title: "Maple", newThread: false },
      ...extra,
    }),
  });
};
const chatOpen = store.createSession({
  cwd: folder,
  agent: "claude",
  model: "m",
  permissionMode: "default",
  title: "Maple",
});
const chatDone = store.createSession({
  cwd: folder,
  agent: "claude",
  model: "m",
  permissionMode: "default",
  title: "Maple",
});
store.createRequest(chatOpen.id, "question", {
  toolName: "AskUserQuestion",
  input: {
    questions: [{ question: "Which forecast service?", options: [{ label: "Open-Meteo" }, { label: "NOAA" }] }],
  },
});
seedTask("task-fx-open", chatOpen.id, {});
seedTask("task-fx-done", chatDone.id, {
  state: "done",
  result: "The timer now skips a run when rain is forecast. Tested on three schedules.",
});
const shot = path.join(folder, "timer-shot.png");
fs.writeFileSync(
  shot,
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAHnOcQAAAAABJRU5ErkJggg==",
    "base64",
  ),
);
store.recordShownArtifact({ projectId: project.id, path: shot, sessionId: chatDone.id, at: clock.now });
await A.setPresence(pondId, {});
// "changes" on the working Task is applied as the Member; "ship" on an unfinished one is refused.
save(
  "room-member-decision-queued",
  await call("POST", `/native/ponds/${pondId}/room/tasks/task-fx-open`, {
    action: "changes",
    text: "Also log each skipped run.",
    key: "fixture-applied-0001",
  }),
  202,
);
await call("POST", `/native/ponds/${pondId}/room/tasks/task-fx-open`, { action: "ship", key: "fixture-refused-0001" });
await A.pass(pondId);
await ownerSync.idle();
await ownerSync.publish(pondId);
save("room-member-page-card", await call("GET", `/native/ponds/${pondId}/room?limit=1`), 200);
save("room-member-away-card", await call("GET", `/native/ponds/${pondId}/room/away?since=0`), 200);

ownerSync.stop();
B.stop();
A.stop();
await server.stop();
await mHost.stop();
await rtdb.stop();
fs.rmSync(tmp, { recursive: true, force: true });
console.log("wrote room-member-*.json and room-member-stream.txt to", out);
