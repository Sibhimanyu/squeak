import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { FakeRtdb } from "../remote/fake-rtdb.js";
import { RtdbRest } from "../remote/rtdb-rest.js";
import { Room } from "../native/room.js";
import { RoomTasks } from "../native/room-tasks.js";
import { NativeStore } from "../native/store.js";
import type { SessionRow } from "../native/types.js";
import { FlotillaBridge } from "./bridge.js";
import { openAt } from "./crypto.js";
import { FakeHost } from "./journey-support.js";
import { RoomSync } from "./room-sync.js";
import { watchRoomAsks } from "./room-asks.js";
import { FlotillaService } from "./service.js";
import { named } from "./named-account.test-fixture.js";
import { readNeedsYouOrder, readThreadStatus } from "./types.js";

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

/** A document of the pond as the Owner's Mac sealed it, opened with the Owner's own pond key. */
async function opened(dir: string, pondId: string, kind: string, id: string): Promise<Record<string, unknown>> {
  const docPath = `channels/${pondId}/${kind}/${id}`;
  const doc = await new RtdbRest(url).get(docPath);
  const pond = JSON.parse(fs.readFileSync(path.join(dir, "flotilla", "ponds.json"), "utf8")).ponds[pondId];
  const dot = String(doc!.box).indexOf(".");
  return openAt(pond.keys[String(doc!.box.slice(0, dot))], docPath, doc!.box.slice(dot + 1));
}

describe("a typed ask reaches the documents the web reads (13.7c)", () => {
  it("a whenever ask puts urgency on its Duck document, and the order puts now first", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "needs-wire-"));
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "needs-wire-project-"));
    dirs.push(dir, folder);
    const service = new FlotillaService({
      store: new RtdbRest(url),
      supportDir: dir,
      account: named("Sibhi"),
      nest: "mac",
    });
    const store = new NativeStore(":memory:");
    const project = store.createProject({ name: "site", rootPath: folder, defaultBranch: "main", kind: "folder" });
    const room = new Room({ store, ownerName: () => "Sibhi", members: () => 1, deliver: async () => {} });
    const tasks = new RoomTasks({
      store,
      room,
      settings: () => ({ askBeforeStarting: true, maxWorkingDucks: 4 }),
      send: async () => undefined,
      newThread: async () => ({}) as SessionRow,
      enabled: () => false,
    });
    const sync = new RoomSync({ service, room, tasks, store, debounceMs: 1 });
    sync.start();
    const host = new FakeHost();
    const bridge = new FlotillaBridge(service, host, { flushMs: 60_000 });
    bridge.start();
    const stop = watchRoomAsks(room, store, bridge);

    const pondId = (await service.createPond({ name: "Site", projectId: project.id })).id;
    const duck = (name: string) => {
      const s = store.createSession({
        cwd: folder,
        agent: "claude",
        model: "m",
        permissionMode: "default",
        title: name,
      });
      store.attachSessionToDuck(store.createDuck({ projectId: project.id, name }).id, s.id);
      host.sessions.set(s.id, store.getSession(s.id)!);
      return s;
    };
    const slow = duck("Slow");
    const fast = duck("Fast");
    const calm = duck("Calm");
    const threads = {
      slow: (await bridge.share(pondId, slow.id)).id,
      fast: (await bridge.share(pondId, fast.id)).id,
      calm: (await bridge.share(pondId, calm.id)).id,
    };

    const needs = (s: SessionRow, urgency: "now" | "whenever") => {
      room.agentPost(s, {
        kind: "needs",
        text: "Which database?",
        ask: { format: "choices", urgency, choices: ["Postgres", "SQLite"] },
      });
      store.setStatus(s.id, "idle");
    };
    needs(slow, "whenever");
    needs(fast, "now");
    await new Promise((r) => setTimeout(r, 0));
    await bridge.flush();
    await sync.idle();

    // The Duck documents say how soon; a chat that asks nothing has no status.
    const slowDoc = await opened(dir, pondId, "threads", threads.slow);
    expect(slowDoc).toMatchObject({ state: "waiting", waitingFor: "question" });
    expect(readThreadStatus(slowDoc.status)).toEqual({ needsYou: { reason: "question", urgency: "whenever" } });
    expect(readThreadStatus((await opened(dir, pondId, "threads", threads.fast)).status)).toEqual({
      needsYou: { reason: "question", urgency: "now" },
    });
    expect((await opened(dir, pondId, "threads", threads.calm)).status).toBeUndefined();

    // The Owner's own member document carries the Room's order: now first, never ranked by the reader.
    const owner = await opened(dir, pondId, "members", service.me.id);
    expect(readNeedsYouOrder(owner.needsYouOrder)).toEqual([threads.fast, threads.slow]);
    expect(room.needsYouOrder(project.id)).toEqual([fast.id, slow.id]);

    // A new turn ends the ask: the status and the order go away.
    host.emit("event", { type: "status", sessionId: slow.id, status: "working" });
    host.emit("event", { type: "status", sessionId: fast.id, status: "working" });
    store.setStatus(slow.id, "working");
    store.setStatus(fast.id, "working");
    await bridge.flush();
    expect((await opened(dir, pondId, "threads", threads.slow)).status).toBeUndefined();
    await sync.idle();
    stop();
    sync.stop();
    bridge.stop();
    service.stop();
  });
});

describe("a question request's event (13.7c)", () => {
  it("carries format, urgency and the recommended index, leaving the labels as the agent wrote them", async () => {
    const { Normalizer } = await import("./normalize.js");
    const payload = {
      toolName: "AskUserQuestion",
      input: { questions: [{ question: "Which?", options: [{ label: "A one" }, { label: "B two (recommended)" }] }] },
    };
    expect(new Normalizer().request("r1", "question", payload)).toEqual({
      type: "question",
      requestId: "r1",
      text: "Which?",
      options: ["A one", "B two (recommended)"],
      format: "choices",
      urgency: "now",
      recommended: 1,
    });
    const free = new Normalizer().request("r2", "question", { input: { questions: [{ question: "Why?" }] } });
    expect(free).toMatchObject({ format: "text", urgency: "now", options: [] });
    expect(free).not.toHaveProperty("recommended");
  });
});
