import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MirrorStore } from "../mirror/mirror-store.js";
import type { MirrorAdapter } from "../mirror/mirror-types.js";
import type { NewRoomPost } from "../native/room.js";
import { NativeStore, type RoomPostRow } from "../native/store.js";
import { signCliqBox } from "./inbox.js";
import { CliqRelayInbox } from "./inbox.js";
import type { MirrorMessage } from "../mirror/mirror-types.js";
import { bindCliqMirror, handleMirrorInbound, startCliqMirror, type CliqRoomMessage } from "./cliq-mirror.js";
import { cliqTarget } from "./cliq-mirror-adapter.js";
import { mirrorHooks } from "./cliq-host.js";
import { runCliqMirror } from "./cliq-mirror-cli.js";

const OWNER = "9001";
const WEBHOOK = "https://cliq.zoho.in/api/v2/bots/squeakbot/message?zapikey=KEY123";
const SECRET = "s".repeat(64);
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "cliq-mirror-"));
  dirs.push(d);
  return d;
}

const adapter: MirrorAdapter = {
  platform: "cliq",
  capabilities: { edit: true, customSender: true },
  post: async () => null,
  edit: async () => true,
};

function setup(opts: { bind?: boolean; adapter?: MirrorAdapter } = {}) {
  const store = new NativeStore(":memory:");
  const project = store.createProject({ name: "app", rootPath: tmp(), defaultBranch: "main", kind: "folder" });
  const mstore = new MirrorStore(new Database(":memory:"));
  if (opts.bind !== false) {
    mstore.setBinding({
      pondId: project.id,
      platform: "cliq",
      target: cliqTarget("squeakpond", "CT_1"),
      enabled: true,
    });
  }
  const posted: NewRoomPost[] = [];
  const room = Object.assign(new EventEmitter(), {
    post(input: NewRoomPost): RoomPostRow {
      posted.push(input);
      const row = store.addRoomPost({
        ...(input.id ? { id: input.id } : {}),
        projectId: input.projectId,
        authorKind: input.author.kind,
        authorId: input.author.id ?? null,
        authorName: input.author.name,
        sessionId: null,
        kind: input.kind,
        level: input.level ?? "room",
        text: input.text,
        toSessionId: null,
        ...(input.threadOf ? { threadOf: input.threadOf } : {}),
        at: Date.now(),
      });
      room.emit("post", row);
      return row;
    },
    replyRef: (_projectId: string, id: string) => ({ threadOf: id }),
    senderName: (r: RoomPostRow) => r.authorName,
  });
  const running = startCliqMirror({
    env: { webhookUrl: WEBHOOK, secret: SECRET, ownerId: OWNER },
    store: mstore,
    room,
    feed: { store, turnsOf: () => [] },
    postById: (id) => store.roomPostById(id),
    adapter: opts.adapter ?? adapter,
  });
  return { store, project, mstore, room, posted, running };
}

const msg = (over: Partial<CliqRoomMessage> = {}): CliqRoomMessage => ({
  chatId: "CT_1",
  messageId: "1796628054042_22806560652",
  orgId: "org1",
  userId: OWNER,
  name: "Sib",
  text: "hello Room",
  ...over,
});

describe("startCliqMirror", () => {
  it("starts with no binding but hears nothing: a Pond linked later needs no restart, an unlinked chat is ignored", () => {
    const t = setup({ bind: false });
    expect(t.running).not.toBeNull();
    expect(t.running!.service.receive(msg())).toMatchObject({ ok: false, reason: "ignored" });
    expect(t.posted).toHaveLength(0);
    expect(handleMirrorInbound(t.running!, { kind: "status" })).toEqual({ ok: true, running: true });
  });

  it("starts when a Pond is bound", () => {
    const t = setup();
    expect(t.running).not.toBeNull();
    expect(t.room.listenerCount("post")).toBe(1);
    t.running!.stop();
    expect(t.room.listenerCount("post")).toBe(0);
  });
});

describe("Cliq inbound, owner only", () => {
  it("posts the owner's channel message into the bound Pond's Room, once", () => {
    const t = setup();
    const first = t.running!.service.receive(msg());
    expect(first).toMatchObject({ ok: true, duplicate: false });
    expect(t.posted).toHaveLength(1);
    expect(t.posted[0]).toMatchObject({
      projectId: t.project.id,
      text: "hello Room",
      author: { kind: "person", id: "owner", name: "Sib" },
    });
    // The same message delivered twice posts nothing new.
    expect(t.running!.service.receive(msg())).toMatchObject({ ok: true, duplicate: true });
    expect(t.posted).toHaveLength(1);
  });

  it("refuses anyone but the owner as not-linked, and posts nothing", () => {
    const t = setup();
    expect(t.running!.service.receive(msg({ userId: "777" }))).toMatchObject({ ok: false, reason: "not-linked" });
    expect(t.posted).toHaveLength(0);
  });

  it("ignores a channel that is not bound, an empty record, and a stale one", () => {
    const t = setup();
    const service = t.running!.service;
    expect(service.receive(msg({ chatId: "CT_other" }))).toMatchObject({ ok: false, reason: "ignored" });
    expect(service.receive(msg({ userId: "" }))).toMatchObject({ ok: false, reason: "ignored" });
    expect(service.receive(msg({ text: "  " }))).toMatchObject({ ok: false, reason: "ignored" });
    expect(service.receive(msg({ sentAt: Date.now() - 11 * 60_000 }))).toMatchObject({ ok: false, reason: "ignored" });
    expect(t.posted).toHaveLength(0);
  });

  it("ignores a message Squeak posted itself, when Cliq reports it back", () => {
    const t = setup();
    t.mstore.setMessage("cliq", t.project.id, "room-post-1", "1796_1", "line");
    expect(t.running!.service.receive(msg({ messageId: "1796_1" }))).toMatchObject({ ok: false, reason: "ignored" });
    expect(t.posted).toHaveLength(0);
  });

  it("handleMirrorInbound maps the forwarded body, and drops a result nobody waits for", () => {
    const t = setup();
    expect(
      handleMirrorInbound(t.running!, {
        kind: "room",
        chatId: "CT_1",
        messageId: "1_2",
        orgId: "o",
        userId: OWNER,
        name: "Sib",
        text: "via host",
      }),
    ).toEqual({ ok: true, duplicate: false });
    expect(
      handleMirrorInbound(t.running!, { kind: "room", chatId: "CT_1", messageId: "3_4", userId: "1", text: "x" }),
    ).toEqual({
      ok: false,
      reason: "not-linked",
    });
    expect(handleMirrorInbound(t.running!, { kind: "result", cmdId: "c", body: "not json" })).toEqual({
      ok: false,
      reason: "ignored",
    });
  });
});

describe("the daemon's side: relay records to the host", () => {
  const signed = (box: object) => {
    const text = JSON.stringify(box);
    return { box: text, sig: signCliqBox(SECRET, text), at: 1 };
  };

  it("reads a room record's ids in one form (%20, space, underscore all alike) and keeps the reply-to", async () => {
    const docs = [
      {
        id: "d1",
        doc: signed({
          kind: "room",
          chatid: "CT_1",
          channelid: "P1",
          orgid: "o",
          userid: OWNER,
          name: "Sib",
          body: "hi",
          messageid: "1796628054042%2022806560652",
          replytoid: "1796628054042 11111111111",
          sentat: 5,
        }),
      },
    ];
    const inbox = new CliqRelayInbox({
      store: { list: async () => docs, delete: async () => undefined },
      relayId: "r".repeat(43),
      secret: SECRET,
      seen: { hasSeenCliqSignature: () => false, markCliqSignatureSeen: () => undefined },
    });
    const [record] = await inbox.list();
    expect(record).toMatchObject({
      kind: "room",
      userId: OWNER,
      body: "hi",
      room: {
        chatId: "CT_1",
        channelId: "P1",
        orgId: "o",
        name: "Sib",
        messageId: "1796628054042_22806560652",
        replyToId: "1796628054042_11111111111",
      },
    });
  });

  it("reads a joined record (the bot was added to a channel) with its chat id", async () => {
    const docs = [
      { id: "d2", doc: signed({ kind: "joined", chatid: "CT_7", channelid: "P7", userid: OWNER, sentat: 5 }) },
    ];
    const inbox = new CliqRelayInbox({
      store: { list: async () => docs, delete: async () => undefined },
      relayId: "r".repeat(43),
      secret: SECRET,
      seen: { hasSeenCliqSignature: () => false, markCliqSignatureSeen: () => undefined },
    });
    const [record] = await inbox.list();
    expect(record).toMatchObject({ kind: "joined", room: { chatId: "CT_7", channelId: "P7" } });
  });

  it("forwards a room record to the host, and stays quiet when no mirror runs there (404)", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const hooks = mirrorHooks(async (b) => void sent.push(b));
    await hooks.onRoom({
      id: "d",
      kind: "room",
      arg: "",
      msgid: null,
      body: "hi",
      userId: OWNER,
      sentAt: 5,
      room: { chatId: "CT_1", channelId: "P1", orgId: "o", name: "Sib", messageId: "1_2", replyToId: null },
    });
    expect(sent[0]).toMatchObject({ kind: "room", chatId: "CT_1", messageId: "1_2", userId: OWNER, text: "hi" });

    const threaded = mirrorHooks(async (b) => void sent.push(b));
    await threaded.onRoom({
      id: "e",
      kind: "room",
      arg: "",
      msgid: null,
      body: "hi",
      userId: OWNER,
      sentAt: 5,
      room: {
        chatId: "CT_1-T-9",
        channelId: "",
        orgId: "o",
        name: "Sib",
        messageId: "1_3",
        replyToId: null,
        chatType: "thread",
        parentChatId: "CT_1",
        title: "kick off",
      },
    });
    expect(sent[1]).toMatchObject({ chatType: "thread", parentChatId: "CT_1", title: "kick off" });

    const none = mirrorHooks(async () => {
      throw Object.assign(new Error("not found"), { status: 404 });
    });
    await expect(
      none.onRoom({
        id: "d",
        kind: "room",
        arg: "",
        msgid: null,
        body: "hi",
        userId: OWNER,
        sentAt: 5,
        room: { chatId: "CT_1", channelId: "P1", orgId: "o", name: "Sib", messageId: "1_2", replyToId: null },
      }),
    ).resolves.toBeUndefined();
  });
});

describe("bind", () => {
  it("makes the channel through the bridge and stores the binding by pond id", async () => {
    const mstore = new MirrorStore(new Database(":memory:"));
    const bridge = {
      run: vi.fn(async () => ({ ok: true, chatId: "CT_77", uniqueName: "squeakapp" })),
    };
    const made = await bindCliqMirror("pond-1", "app", { bridge, store: mstore });
    expect(made).toEqual({ unique: "squeakapp", chatId: "CT_77" });
    expect(bridge.run).toHaveBeenCalledWith("create-channel", {
      name: "Squeak app",
      description: expect.stringContaining("app"),
    });
    expect(mstore.getBinding("pond-1", "cliq")).toMatchObject({ target: "squeakapp|CT_77", enabled: true });
  });

  it("binds nothing when Cliq does not say which channel it made", async () => {
    const mstore = new MirrorStore(new Database(":memory:"));
    await expect(
      bindCliqMirror("pond-1", "app", { bridge: { run: async () => ({ ok: true }) }, store: mstore }),
    ).rejects.toThrow(/which channel/);
    expect(mstore.getBinding("pond-1", "cliq")).toBeNull();
  });
});

describe("squeak cliq-mirror (CLI)", () => {
  function home(): { dir: string; envPath: string; pondId: string } {
    const dir = tmp();
    const store = new NativeStore(path.join(dir, "native.db"));
    const pond = store.createProject({ name: "my app", rootPath: tmp(), defaultBranch: "main", kind: "folder" });
    store.close();
    const envPath = path.join(dir, ".env");
    fs.writeFileSync(envPath, "");
    return { dir, envPath, pondId: pond.id };
  }
  const env = {
    SQUEAK_CLIQ_WEBHOOK_URL: WEBHOOK,
    SQUEAK_CLIQ_RELAY_SECRET: SECRET,
    SQUEAK_CLIQ_OWNER_ID: OWNER,
  };

  it("bind creates the channel with a fake fetch and records it; a second bind says it is already done", async () => {
    const h = home();
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ ok: true, chat_id: "CT_5", unique_name: "squeakmyapp" })),
    );
    const out = await runCliqMirror(h.envPath, env, ["bind", h.pondId], {
      supportDir: h.dir,
      cloud: null,
      fetch: fetchImpl as unknown as typeof fetch,
    });
    expect(out.join("\n")).toContain("squeakmyapp");
    expect(out.join("\n")).not.toContain(SECRET);
    const sent = JSON.parse((fetchImpl.mock.calls[0] as unknown as [URL, RequestInit])[1].body as string) as {
      box: string;
      sig: string;
    };
    expect(sent.sig).toBe(signCliqBox(SECRET, sent.box));
    expect(JSON.parse(sent.box)).toMatchObject({ op: "create-channel", name: "Squeak my app" });

    const again = await runCliqMirror(h.envPath, env, ["bind", h.pondId], {
      supportDir: h.dir,
      cloud: null,
      fetch: fetchImpl as unknown as typeof fetch,
    });
    expect(again[0]).toContain("already mirrored");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect((await runCliqMirror(h.envPath, env, ["status"], { supportDir: h.dir, cloud: null }))[0]).toContain(
      `${h.pondId} -> squeakmyapp`,
    );
  });

  it("refuses a pond id that does not exist, before any call to Cliq", async () => {
    const h = home();
    const fetchImpl = vi.fn();
    const out = await runCliqMirror(h.envPath, env, ["bind", "nope"], {
      supportDir: h.dir,
      cloud: null,
      fetch: fetchImpl as unknown as typeof fetch,
    });
    expect(out[0]).toContain("No Pond");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("Cliq threads, both ways", () => {
  /** An adapter that answers each post with the next Cliq id and keeps what it was asked to send. */
  function recording() {
    const sent: MirrorMessage[] = [];
    let n = 0;
    const a: MirrorAdapter = {
      platform: "cliq",
      capabilities: { edit: true, customSender: true },
      post: async (_t, msg) => {
        sent.push(msg);
        return `${1000 + ++n}_1`;
      },
      edit: async () => true,
    };
    return { sent, a };
  }
  const person = (t: ReturnType<typeof setup>, over: Partial<Parameters<NativeStore["addRoomPost"]>[0]>) =>
    t.store.addRoomPost({
      projectId: t.project.id,
      authorKind: "person",
      authorId: "owner",
      authorName: "Sib",
      sessionId: null,
      kind: "message",
      level: "room",
      text: "x",
      toSessionId: null,
      at: Date.now(),
      ...over,
    });
  const threadMsg = (over: Partial<CliqRoomMessage> = {}): CliqRoomMessage => ({
    ...msg({ chatId: "CT_1-T-77", messageId: "2000_5" }),
    thread: { parentChatId: "CT_1", title: "kick off the plan" },
    ...over,
  });

  it("a thread started in the Room goes to the root's Cliq message, then the chat is learned from the first reply in Cliq", async () => {
    const r = recording();
    const t = setup({ adapter: r.a });
    const root = person(t, { text: "kick off the plan" });
    t.room.emit("post", root);
    await vi.waitFor(() => expect(r.sent).toHaveLength(1));
    // A reply in the thread in the Room: sent under the root's Cliq id (1001_1), chat not known yet.
    const reply = person(t, { text: "first reply", threadOf: root.id });
    t.room.emit("post", reply);
    await vi.waitFor(() => expect(r.sent).toHaveLength(2));
    expect(r.sent[1]!.thread).toEqual({ rootExternalId: "1001_1", chatId: null });
    expect(t.mstore.threadByRoot("cliq", t.project.id, root.id)).toMatchObject({
      externalRootId: "1001_1",
      threadChatId: null,
    });

    // Someone answers inside the thread in Cliq: it lands in the Room as a reply in that thread, and the chat id is kept.
    const heard = t.running!.service.receive(threadMsg());
    expect(heard).toMatchObject({ ok: true, duplicate: false });
    expect(t.posted.at(-1)).toMatchObject({ threadOf: root.id, text: "hello Room" });
    expect(t.mstore.threadByChat("cliq", t.project.id, "CT_1-T-77")?.rootPostId).toBe(root.id);

    // Later Room replies go into the thread's own chat.
    t.room.emit("post", person(t, { text: "second reply", threadOf: root.id }));
    await vi.waitFor(() => expect(r.sent).toHaveLength(3));
    expect(r.sent[2]!.thread).toEqual({ rootExternalId: "1001_1", chatId: "CT_1-T-77" });
  });

  it("a thread started in Cliq on a mirrored message is matched by its title and posts into that Room thread", async () => {
    const r = recording();
    const t = setup({ adapter: r.a });
    const root = person(t, { text: "kick off the plan" });
    t.room.emit("post", root);
    await vi.waitFor(() => expect(r.sent).toHaveLength(1));
    const first = t.running!.service.receive(
      threadMsg({ thread: { parentChatId: "CT_1", title: "Kick off the plan" } }),
    );
    expect(first).toMatchObject({ ok: true });
    expect(t.posted.at(-1)).toMatchObject({ threadOf: root.id });
    // The second message of the same thread needs no title: the chat id is known.
    t.running!.service.receive(threadMsg({ messageId: "2001_5", thread: { parentChatId: "CT_1", title: "" } }));
    expect(t.posted.at(-1)).toMatchObject({ threadOf: root.id });
  });

  it("a thread opened on a message the Room never saw posts as a main-Room line, not into a wrong thread", async () => {
    const r = recording();
    const t = setup({ adapter: r.a });
    t.room.emit("post", person(t, { text: "something else entirely" }));
    await vi.waitFor(() => expect(r.sent).toHaveLength(1));
    const out = t.running!.service.receive(threadMsg({ thread: { parentChatId: "CT_1", title: "kick off the plan" } }));
    expect(out).toMatchObject({ ok: true });
    expect(t.posted.at(-1)).not.toHaveProperty("threadOf");
  });

  it("routes a thread message by its parent channel and ignores one under a channel that is not mirrored", () => {
    const t = setup();
    expect(t.running!.service.receive(threadMsg({ thread: { parentChatId: "CT_other", title: "x" } }))).toMatchObject({
      ok: false,
      reason: "ignored",
    });
    expect(t.posted).toHaveLength(0);
  });

  it("only the owner is heard in a thread, as in the channel", () => {
    const t = setup();
    expect(t.running!.service.receive(threadMsg({ userId: "777" }))).toMatchObject({ ok: false, reason: "not-linked" });
  });

  it("the host's inbound handler carries a thread's fields through to the service", async () => {
    const r = recording();
    const t = setup({ adapter: r.a });
    t.room.emit("post", person(t, { text: "kick off the plan" }));
    await vi.waitFor(() => expect(r.sent).toHaveLength(1));
    const result = handleMirrorInbound(t.running!, {
      kind: "room",
      chatId: "CT_1-T-77",
      messageId: "2000_5",
      orgId: "org1",
      userId: OWNER,
      name: "Sib",
      text: "in the thread",
      sentAt: Date.now(),
      chatType: "thread",
      parentChatId: "CT_1",
      title: "kick off the plan",
    });
    expect(result).toMatchObject({ ok: true });
    expect(t.posted.at(-1)).toMatchObject({ text: "in the thread" });
    expect(t.posted.at(-1)).toHaveProperty("threadOf");
  });
});
