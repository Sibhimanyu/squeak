// A Member reads an Owner's Duck read-only through the Pond's thread documents, and steers it from the Room (or directly when
// the Pond policy lets them). Two Macs over one FakeRtdb: the Owner's host (a FakeHost) and the Member's service.
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { FakeRtdb } from "../remote/fake-rtdb.js";
import { RtdbRest } from "../remote/rtdb-rest.js";
import type { HostEvent } from "../native/host.js";
import type { MessageRow, RequestRow, SessionRow } from "../native/types.js";
import { Room } from "../native/room.js";
import { RoomTasks } from "../native/room-tasks.js";
import { NativeStore } from "../native/store.js";
import { FlotillaBridge, type HostPort } from "./bridge.js";
import { FlotillaService } from "./service.js";
import { RoomSync } from "./room-sync.js";
import { memberZoom } from "./member-zoom.js";
import { admitMember } from "./admit-member.test-fixture.js";
import { named } from "./named-account.test-fixture.js";
import { FlotillaError } from "./types.js";

class FakeHost extends EventEmitter implements HostPort {
  sessions = new Map<string, SessionRow>();
  messages: MessageRow[] = [];
  ducks = new Map<string, { id: string; name: string }>();
  project = "";
  onEvent(l: (e: HostEvent) => void) {
    this.on("event", l);
    return () => void this.off("event", l);
  }
  getSession = (id: string) => this.sessions.get(id) ?? null;
  messagesAfter = (id: string, seq: number) => this.messages.filter((m) => m.sessionId === id && m.seq > seq);
  openRequests = (): RequestRow[] => [];
  workspace = () => null;
  projectOf = (id: string) => (this.sessions.has(id) ? this.project : null);
  openChats = () => [...this.sessions.keys()];
  duck = (id: string) => {
    const d = this.ducks.get(id);
    return { name: d?.name ?? null, open: true, ...(d ? { id: d.id } : {}) };
  };
  async send() {
    return { queued: false };
  }
  respond() {}
  note() {}
  setGuestTurn() {}
  say(sessionId: string, kind: string, payload: unknown, role: "agent" | "user" = "agent") {
    const seq = this.messages.length + 1;
    const createdAt = new Date().toISOString();
    this.messages.push({ seq, sessionId, role, kind, payload, createdAt });
    this.emit("event", { type: "message", sessionId, seq, role, kind, payload, createdAt } satisfies HostEvent);
  }
}

const session = (id: string, createdAt = new Date().toISOString()): SessionRow => ({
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
  createdAt,
  updatedAt: "",
  lastTurnEndedAt: null,
  prunedThrough: 0,
  archivedAt: null,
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

const ownerAway = { v: false };

function mac(name: string, presence = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "member-zoom-"));
  dirs.push(dir);
  const owner = { id: "" };
  const service = new FlotillaService({
    store: new RtdbRest(url),
    supportDir: dir,
    account: named(name),
    nest: name + "-mac",
    ...(presence ? { presenceOf: async () => [{ memberId: owner.id, online: !ownerAway.v }] } : {}),
  });
  return { dir, service, owner };
}

const mentionable = (store: NativeStore, room: Room) =>
  new RoomTasks({
    store,
    room,
    settings: () => ({ askBeforeStarting: true, maxWorkingDucks: 4 }),
    send: async () => undefined,
    newThread: async () => ({}) as SessionRow,
    call: async () => '{"task":false,"title":"","text":"","carries":[]}',
    enabled: () => false,
  });

describe("a Member reads and steers an Owner's Duck", () => {
  let A: ReturnType<typeof mac>;
  let B: ReturnType<typeof mac>;
  const host = new FakeHost();
  const started = new Set<(sessionId: string) => void>();
  let bridge: FlotillaBridge;
  let pondId = "";
  let roomStore: NativeStore;
  let roomSync: RoomSync;
  let projectId = "";
  let bRoom: RoomSync;

  beforeAll(async () => {
    A = mac("Sibhi");
    B = mac("Aarav", true);
    roomStore = new NativeStore(":memory:");
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "member-zoom-folder-"));
    dirs.push(folder);
    projectId = roomStore.createProject({ name: "site", rootPath: folder, defaultBranch: "main", kind: "folder" }).id;
    host.project = projectId;
    const room = new Room({ store: roomStore, ownerName: () => "Sibhi" });
    roomSync = new RoomSync({
      service: A.service,
      room,
      tasks: mentionable(roomStore, room),
      store: roomStore,
      debounceMs: 1,
    });
    roomSync.start();
    bridge = new FlotillaBridge(A.service, host, {
      flushMs: 60_000,
      autoShareDelayMs: 0,
      chatStarted: (l) => {
        started.add(l);
        return () => void started.delete(l);
      },
    });
    bridge.start();
    pondId = (await A.service.createPond({ name: "Site", projectId })).id;
    // Room first, as a new Pond is: set before anyone is admitted, so the test fixture leaves it alone.
    await A.service.setPolicy(pondId, { reachDucks: "room", startDucks: "room" });
    await admitMember(A.service, B.service, pondId, "member");
    A.owner.id = A.service.me.id;
    B.owner.id = A.service.me.id;
    await B.service.refresh(pondId);
    await A.service.view(pondId);
    const bStore = new NativeStore(":memory:");
    const bRoomHost = new Room({ store: bStore });
    bRoom = new RoomSync({
      service: B.service,
      room: bRoomHost,
      tasks: mentionable(bStore, bRoomHost),
      store: bStore,
      debounceMs: 1,
    });
  });

  const startDuck = async (sessionId: string, duck: { id: string; name: string }) => {
    host.sessions.set(sessionId, session(sessionId));
    host.ducks.set(sessionId, duck);
    for (const l of started) l(sessionId);
    await vi.waitFor(() => expect(A.service.threadOfSession(pondId, sessionId)).not.toBeNull(), { timeout: 5000 });
  };

  it("a Room Duck of a shared Pond is shared by default, and its turn reaches the Member's timeline", async () => {
    expect(A.service.peoplePondOf(projectId)).toBe(pondId);
    await startDuck("s1", { id: "duck-1", name: "Pip" });
    host.say("s1", "user/text", { text: "Fix the login" }, "user");
    host.say("s1", "assistant", { message: { content: [{ type: "text", text: "On it." }] } });
    await bridge.flush();
    await B.service.refresh(pondId);
    const zoom = await memberZoom(B.service, pondId, "duck-1", 0);
    expect(zoom.events.map((e) => e.type)).toContain("agent");
    expect(zoom.events.find((e) => e.type === "agent")).toMatchObject({ text: "On it." });
    expect(zoom.ownerOffline).toBeUndefined();
    expect(zoom.composer).toMatchObject({ mode: "room-mention", mention: "@Pip", canPost: true });
    // Paging: only what is newer than `after`.
    const later = await memberZoom(B.service, pondId, "duck-1", zoom.lastSeq);
    expect(later.events).toEqual([]);
  });

  it("the Member's @mention post reaches the Owner's Room", async () => {
    const sent = await bRoom.post(pondId, "@Pip use port 4000");
    expect(sent.id).toBeTruthy();
    await A.service.pass(pondId);
    await roomSync.idle();
    expect(roomStore.roomPosts(projectId, { limit: 50 }).some((r) => r.text === "@Pip use port 4000")).toBe(true);
  });

  it("the composer goes direct when the Pond policy lets this Member message the Duck", async () => {
    await A.service.setPolicy(pondId, { overrides: { [B.service.me.id]: { reachDucks: "direct" } } });
    await B.service.refresh(pondId);
    const zoom = await memberZoom(B.service, pondId, "duck-1", 0);
    expect(zoom.composer).toMatchObject({ mode: "direct", mention: "@Pip" });
    expect(zoom.composer.refusal).toBeUndefined();
    await A.service.setPolicy(pondId, { overrides: { [B.service.me.id]: null } });
    await B.service.refresh(pondId);
    expect((await memberZoom(B.service, pondId, "duck-1", 0)).composer.mode).toBe("room-mention");
  });

  it("the backfill shares only chats that started after the Pond's first invite, and never a Private one", async () => {
    const pondRecord = (A.service as unknown as { pond(id: string): { invitedAt?: number } }).pond(pondId);
    const invitedAt = pondRecord.invitedAt!;
    expect(invitedAt).toBeGreaterThan(0);
    host.sessions.set("before", session("before", new Date(invitedAt - 60_000).toISOString()));
    host.ducks.set("before", { id: "duck-before", name: "Elder" });
    host.say("before", "assistant", { message: { content: [{ type: "text", text: "from before the invite" }] } });
    host.sessions.set("after-private", session("after-private"));
    host.ducks.set("after-private", { id: "duck-after-private", name: "Shy" });
    host.say("after-private", "assistant", { message: { content: [{ type: "text", text: "private after" }] } });
    await bridge.share(pondId, "after-private", { private: true });
    host.sessions.set("after", session("after"));
    host.ducks.set("after", { id: "duck-after", name: "Fresh" });
    host.say("after", "assistant", { message: { content: [{ type: "text", text: "fresh and visible" }] } });

    expect((await bridge.backfillPeoplePonds()).shared).toBe(1);
    const written = JSON.stringify(await new RtdbRest(url).list(`channels/${pondId}/tevents`));
    expect(written).not.toContain("from before the invite");
    expect(written).not.toContain("private after");
    await B.service.refresh(pondId);
    await expect(memberZoom(B.service, pondId, "duck-before", 0)).rejects.toMatchObject({ status: 404 });
    await expect(memberZoom(B.service, pondId, "duck-after-private", 0)).rejects.toMatchObject({ status: 404 });
    expect((await memberZoom(B.service, pondId, "duck-after", 0)).events.length).toBeGreaterThan(0);

    // A Pond whose first invite was never recorded shares nothing: no chat can be shown to be newer than it.
    delete pondRecord.invitedAt;
    host.sessions.set("legacy", session("legacy"));
    expect((await bridge.backfillPeoplePonds()).shared).toBe(0);
    pondRecord.invitedAt = invitedAt;
    host.sessions.delete("legacy");
  });

  it("a Private Duck is never written, and a Member finds nothing for it", async () => {
    host.sessions.set("sp", session("sp"));
    host.ducks.set("sp", { id: "duck-private", name: "Hush" });
    await bridge.share(pondId, "sp", { private: true });
    host.say("sp", "assistant", { message: { content: [{ type: "text", text: "secret" }] } });
    await bridge.flush();
    // A new chat start for the same session does not share it either.
    for (const l of started) l("sp");
    // The share queue is one chain: this runs after the start announcement above has been looked at.
    await bridge.backfillPeoplePonds();
    const written = JSON.stringify(await new RtdbRest(url).list(`channels/${pondId}/tevents`));
    expect(written).not.toContain("secret");
    await B.service.refresh(pondId);
    await expect(memberZoom(B.service, pondId, "duck-private", 0)).rejects.toMatchObject({ status: 404 });
  });

  it("the Owner's own Mac is told to open the Duck here, not through the cloud", async () => {
    await expect(memberZoom(A.service, pondId, "duck-1", 0)).rejects.toBeInstanceOf(FlotillaError);
  });

  it("backfills a Duck that already exists, once", async () => {
    host.sessions.set("old", session("old"));
    host.ducks.set("old", { id: "duck-old", name: "Moss" });
    host.say("old", "assistant", { message: { content: [{ type: "text", text: "from before" }] } });
    const first = await bridge.backfillPeoplePonds();
    expect(first.shared).toBe(1);
    expect((await bridge.backfillPeoplePonds()).shared).toBe(0);
    await B.service.refresh(pondId);
    const zoom = await memberZoom(B.service, pondId, "duck-old", 0);
    expect(zoom.events.some((e) => e.type === "agent" && "text" in e && e.text === "from before")).toBe(true);
  });

  it("with the Owner's Mac offline the Member still reads, stamped as of when it last published", async () => {
    ownerAway.v = true;
    const zoom = await memberZoom(B.service, pondId, "duck-1", 0);
    expect(zoom.ownerOffline).toBe(true);
    expect(zoom.asOf).toBeGreaterThan(0);
    expect(zoom.asOfLine).toMatch(/Sibhi's Mac is offline\. Showing the chat as of \d\d:\d\d\./);
    expect(zoom.events.length).toBeGreaterThan(0);
    ownerAway.v = false;
  });
});
