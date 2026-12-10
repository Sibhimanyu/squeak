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
import type { MirrorMembersPort, RoomMirrorOptions } from "../mirror/room-mirror.js";
import { DEFAULT_POLICY } from "../shared/pond-policy.js";
import {
  bindCliqMirror,
  buildCliqMirrorParts,
  CUT_NOTE,
  CliqMirrorService,
  handleMirrorInbound,
  startCliqMirror,
  type CliqRoomMessage,
} from "./cliq-mirror.js";
import { cliqTarget, EchoGuard, PeopleBook } from "./cliq-mirror-adapter.js";
import { CliqInboundJournal } from "./cliq-inbound.js";
import { mirrorHooks } from "./cliq-host.js";
import { CliqReconciler } from "./cliq-reconcile.js";
import type { HistoryMessage } from "./cliq-bridge.js";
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

function setup(
  opts: {
    bind?: boolean;
    adapter?: MirrorAdapter;
    members?: MirrorMembersPort;
    tasks?: RoomMirrorOptions["tasks"];
    memberSlots?: RoomMirrorOptions["memberSlots"];
  } = {},
) {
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
        at: input.at ?? Date.now(),
      });
      room.emit("post", row);
      return row;
    },
    replyRef: (_projectId: string, id: string) => ({ threadOf: id }),
    editPost: (id: string, actor: { id: string }, text: unknown) => {
      const r = store.roomPostById(id)!;
      if ((r.authorId ?? "owner") !== actor.id) throw new Error("You can only change your own posts.");
      store.editRoomPost(id, String(text), Date.now());
      return store.roomPostById(id)!;
    },
    deletePost: (id: string, actor: { id: string }) => {
      const r = store.roomPostById(id)!;
      if ((r.authorId ?? "owner") !== actor.id) throw new Error("You can only change your own posts.");
      store.tombstoneRoomPost(id, Date.now());
      return store.roomPostById(id)!;
    },
    senderName: (r: RoomPostRow) => r.authorName,
  });
  const running = startCliqMirror({
    env: { webhookUrl: WEBHOOK, secret: SECRET, ownerId: OWNER },
    store: mstore,
    room,
    feed: { store, turnsOf: () => [] },
    postById: (id) => store.roomPostById(id),
    adapter: opts.adapter ?? adapter,
    ...(opts.members ? { members: opts.members } : {}),
    ...(opts.tasks ? { tasks: opts.tasks } : {}),
    ...(opts.memberSlots ? { memberSlots: opts.memberSlots } : {}),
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
  it("starts with no binding but hears nothing: a Pond linked later needs no restart, an unlinked chat is ignored", async () => {
    const t = setup({ bind: false });
    expect(t.running).not.toBeNull();
    expect(await t.running!.service.receive(msg())).toMatchObject({ ok: false, reason: "ignored" });
    expect(t.posted).toHaveLength(0);
    expect(await handleMirrorInbound(t.running!, { kind: "status" })).toEqual({ ok: true, running: true });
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
  it("posts the owner's channel message into the bound Pond's Room, once", async () => {
    const t = setup();
    const first = await t.running!.service.receive(msg());
    expect(first).toMatchObject({ ok: true, duplicate: false });
    expect(t.posted).toHaveLength(1);
    expect(t.posted[0]).toMatchObject({
      projectId: t.project.id,
      text: "hello Room",
      author: { kind: "person", id: "owner", name: "Sib" },
    });
    // The same message delivered twice posts nothing new.
    expect(await t.running!.service.receive(msg())).toMatchObject({ ok: true, duplicate: true });
    expect(t.posted).toHaveLength(1);
  });

  it("refuses anyone but the owner as not-linked, and posts nothing", async () => {
    const t = setup();
    expect(await t.running!.service.receive(msg({ userId: "777" }))).toMatchObject({ ok: false, reason: "not-linked" });
    expect(t.posted).toHaveLength(0);
  });

  it("ignores a channel that is not bound, an empty record, and a stale one", async () => {
    const t = setup();
    const service = t.running!.service;
    expect(await service.receive(msg({ chatId: "CT_other" }))).toMatchObject({ ok: false, reason: "ignored" });
    expect(await service.receive(msg({ userId: "" }))).toMatchObject({ ok: false, reason: "ignored" });
    expect(await service.receive(msg({ text: "  " }))).toMatchObject({ ok: false, reason: "ignored" });
    expect(await service.receive(msg({ sentAt: Date.now() + 5 * 60_000 }))).toMatchObject({
      ok: false,
      reason: "ignored",
    });
    expect(t.posted).toHaveLength(0);
  });

  it("catches up: a message the Mac heard 2 hours late is posted with the time it was sent in Cliq", async () => {
    const t = setup();
    const sentAt = Date.now() - 2 * 60 * 60_000;
    expect(await t.running!.service.receive(msg({ sentAt }))).toMatchObject({ ok: true, duplicate: false });
    expect(t.posted).toHaveLength(1);
    expect(t.posted[0]!.at).toBe(sentAt);
    expect(t.store.roomPostById(t.posted[0]!.id!)!.at).toBe(sentAt);
    // Replayed later: the same post, nothing new.
    expect(await t.running!.service.receive(msg({ sentAt }))).toMatchObject({ ok: true, duplicate: true });
    expect(t.posted).toHaveLength(1);
  });

  it("accepts a message up to 7 days old and drops one of 8 days", async () => {
    const t = setup();
    const day = 24 * 60 * 60_000;
    expect(await t.running!.service.receive(msg({ messageId: "1_6", sentAt: Date.now() - 6 * day }))).toMatchObject({
      ok: true,
    });
    expect(await t.running!.service.receive(msg({ messageId: "1_8", sentAt: Date.now() - 8 * day }))).toMatchObject({
      ok: false,
      reason: "ignored",
    });
    expect(t.posted.map((p) => p.id)).toEqual(["mx:cliq:1_6"]);
  });

  it("applies an old edit and an old delete of a message it posted", async () => {
    const t = setup();
    const at = Date.now() - 3 * 60 * 60_000;
    await t.running!.service.receive(msg({ sentAt: at }));
    expect(
      await t.running!.service.receive(msg({ sentAt: at + 1_000, action: "edited", text: "changed" })),
    ).toMatchObject({
      ok: true,
    });
    expect(t.store.roomPostById("mx:cliq:1796628054042_22806560652")!.text).toBe("changed");
    expect(await t.running!.service.receive(msg({ sentAt: at + 2_000, action: "deleted", text: "" }))).toMatchObject({
      ok: true,
    });
    expect(t.store.roomPostById("mx:cliq:1796628054042_22806560652")!.deletedAt).not.toBeNull();
  });

  it("ignores a message Squeak posted itself, when Cliq reports it back", async () => {
    const t = setup();
    t.mstore.setMessage("cliq", t.project.id, "room-post-1", "1796_1", "line");
    expect(await t.running!.service.receive(msg({ messageId: "1796_1" }))).toMatchObject({
      ok: false,
      reason: "ignored",
    });
    expect(t.posted).toHaveLength(0);
  });

  it("handleMirrorInbound maps the forwarded body, and drops a result nobody waits for", async () => {
    const t = setup();
    expect(
      await handleMirrorInbound(t.running!, {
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
      await handleMirrorInbound(t.running!, { kind: "room", chatId: "CT_1", messageId: "3_4", userId: "1", text: "x" }),
    ).toEqual({
      ok: false,
      reason: "not-linked",
      message: "Connect Squeak first.",
    });
    expect(await handleMirrorInbound(t.running!, { kind: "result", cmdId: "c", body: "not json" })).toEqual({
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

  it("forwards a room record to the host, and keeps it for a retry when no mirror runs there yet (404)", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const hooks = mirrorHooks(async (b) => (sent.push(b), { ok: true }));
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

    const threaded = mirrorHooks(async (b) => (sent.push(b), { ok: true }));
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
    ).rejects.toMatchObject({ status: 404 });
  });
});

describe("bind", () => {
  it("makes the channel through the bridge and stores the binding by pond id", async () => {
    const mstore = new MirrorStore(new Database(":memory:"));
    const bridge = {
      run: vi.fn(async () => ({ ok: true, chatId: "CT_77", uniqueName: "squeakapp" })),
    };
    const made = await bindCliqMirror("pond-1", "app", { bridge, store: mstore });
    expect(made).toEqual({ unique: "squeakapp", chatId: "CT_77", threads: null, botAdded: null });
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

describe("squeakd cliq-mirror (CLI)", () => {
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
      capabilities: { edit: true, customSender: true, threads: true },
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
    const heard = await t.running!.service.receive(threadMsg());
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
    const first = await t.running!.service.receive(
      threadMsg({ thread: { parentChatId: "CT_1", title: "Kick off the plan" } }),
    );
    expect(first).toMatchObject({ ok: true });
    expect(t.posted.at(-1)).toMatchObject({ threadOf: root.id });
    // The second message of the same thread needs no title: the chat id is known.
    await t.running!.service.receive(threadMsg({ messageId: "2001_5", thread: { parentChatId: "CT_1", title: "" } }));
    expect(t.posted.at(-1)).toMatchObject({ threadOf: root.id });
  });

  it("a thread opened on a message the Room never saw posts as a main-Room line, not into a wrong thread", async () => {
    const r = recording();
    const t = setup({ adapter: r.a });
    t.room.emit("post", person(t, { text: "something else entirely" }));
    await vi.waitFor(() => expect(r.sent).toHaveLength(1));
    const out = await t.running!.service.receive(
      threadMsg({ thread: { parentChatId: "CT_1", title: "kick off the plan" } }),
    );
    expect(out).toMatchObject({ ok: true });
    expect(t.posted.at(-1)).not.toHaveProperty("threadOf");
  });

  it("routes a thread message by its parent channel and ignores one under a channel that is not mirrored", async () => {
    const t = setup();
    expect(
      await t.running!.service.receive(threadMsg({ thread: { parentChatId: "CT_other", title: "x" } })),
    ).toMatchObject({
      ok: false,
      reason: "ignored",
    });
    expect(t.posted).toHaveLength(0);
  });

  it("only the owner is heard in a thread, as in the channel", async () => {
    const t = setup();
    expect(await t.running!.service.receive(threadMsg({ userId: "777" }))).toMatchObject({
      ok: false,
      reason: "not-linked",
    });
  });

  it("the host's inbound handler carries a thread's fields through to the service", async () => {
    const r = recording();
    const t = setup({ adapter: r.a });
    t.room.emit("post", person(t, { text: "kick off the plan" }));
    await vi.waitFor(() => expect(r.sent).toHaveLength(1));
    const result = await handleMirrorInbound(t.running!, {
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

describe("Cliq inbound, linked Members", () => {
  const members = (role: "member" | "viewer" | null): MirrorMembersPort => ({
    memberOf: (_pond, account) =>
      account === "owner"
        ? { memberId: "owner", role: "owner" }
        : account === "u-sam" && role
          ? { memberId: "m-sam", role }
          : null,
    policyOf: () => DEFAULT_POLICY,
  });
  const sam = (over: Partial<CliqRoomMessage> = {}) =>
    msg({ userId: "9002", name: "Sam", accountId: "u-sam", ...over });

  it("posts a linked Member's message as that Member", async () => {
    const t = setup({ members: members("member") });
    expect(await t.running!.service.receive(sam())).toMatchObject({ ok: true, duplicate: false });
    expect(t.posted[0]).toMatchObject({ text: "hello Room", author: { kind: "person", id: "m-sam", name: "Sam" } });
  });

  it("refuses a Viewer, and a linked account that is not a Member of this Pond", async () => {
    const viewer = setup({ members: members("viewer") });
    expect(await viewer.running!.service.receive(sam())).toMatchObject({ ok: false, reason: "refused" });
    expect(viewer.posted).toHaveLength(0);
    const outsider = setup({ members: members(null) });
    const journal = new CliqInboundJournal(new Database(":memory:"));
    const { onRoom } = mirrorHooks((body) => handleMirrorInbound(outsider.running!, body), undefined, {
      ownerId: OWNER,
      accountOf: async () => "u-sam",
      nudge: async () => {},
    });
    await journal.drain(
      {
        list: async () => [
          {
            id: "outside",
            kind: "room",
            arg: "",
            msgid: null,
            body: "hello Room",
            userId: "9002",
            sentAt: Date.now(),
            room: { chatId: "CT_1", channelId: "P1", name: "Sam", orgId: "org1", messageId: "1900_1", replyToId: null },
          },
        ],
        delete: async () => {},
      },
      onRoom,
    );
    expect(journal.deadLetters().reasons).toEqual([{ reason: "Only members of this Pond can post here.", count: 1 }]);
    expect(outsider.posted).toHaveLength(0);
  });

  it("an unlinked person (no account came with the message) is not linked, and posts nothing", async () => {
    const t = setup({ members: members("member") });
    expect(await t.running!.service.receive(sam({ accountId: undefined as never }))).toMatchObject({
      ok: false,
      reason: "not-linked",
    });
    expect(t.posted).toHaveLength(0);
  });

  it("the Owner is the Owner whatever account a message claims", async () => {
    const t = setup({ members: members(null) });
    await t.running!.service.receive(msg({ accountId: "u-sam" }));
    expect(t.posted[0]).toMatchObject({ author: { id: "owner" } });
  });

  it("carries the account the daemon found through the host's inbound handler", async () => {
    const t = setup({ members: members("member") });
    const out = await handleMirrorInbound(t.running!, {
      kind: "room",
      chatId: "CT_1",
      messageId: "3000_1",
      orgId: "org1",
      userId: "9002",
      name: "Sam",
      text: "from Sam",
      sentAt: Date.now(),
      accountId: "u-sam",
    });
    expect(out).toMatchObject({ ok: true });
    expect(t.posted.at(-1)).toMatchObject({ author: { id: "m-sam" } });
    // Without it the same sender is not linked.
    const again = await handleMirrorInbound(t.running!, {
      kind: "room",
      chatId: "CT_1",
      messageId: "3000_2",
      orgId: "org1",
      userId: "9002",
      name: "Sam",
      text: "again",
      sentAt: Date.now(),
    });
    expect(again).toMatchObject({ ok: false, reason: "not-linked" });
  });
});

describe("the Owner's echo and the people book", () => {
  it("drops the Owner's own post by its id, never by its words: the same words typed later are heard", async () => {
    const t = setup();
    const echoes = new EchoGuard();
    const people = new PeopleBook();
    const received: unknown[] = [];
    const service = new CliqMirrorService({
      store: t.mstore,
      mirror: {
        receive: (m) => (received.push(m), { ok: true, postId: "x", duplicate: false }),
        edit: () => ({ ok: true, postId: "x", duplicate: false }),
        remove: () => ({ ok: true, postId: "x", duplicate: false }),
      },
      ownerId: OWNER,
      postById: () => null,
      echoes,
      people,
    });
    echoes.own("5_1");
    expect(await service.receive(msg({ text: "*ship* it", messageId: "5_1" }))).toMatchObject({
      ok: false,
      reason: "ignored",
    });
    expect(received).toHaveLength(0);
    // The same words from the Owner, another message: heard.
    expect(await service.receive(msg({ text: "*ship* it", messageId: "5_2" }))).toMatchObject({ ok: true });
    // Someone else with the same words as an own post is never taken for the echo.
    await service.receive(msg({ userId: "777", accountId: "u-x", name: "Asha", text: "ship it", messageId: "5_3" }));
    expect(received).toHaveLength(2);
    // The Owner and a linked person are remembered by name for mentions; an unlinked one is not.
    await service.receive(msg({ userId: "888", name: "Stranger", messageId: "5_4" }));
    expect(
      people
        .names()
        .map((p) => p.name)
        .sort(),
    ).toEqual(["Asha", "Sib"]);
  });
});

describe("person posts out, and replies back", () => {
  it("the Owner's Room message goes out as themselves, a linked Member's as '<Name> via Squeak', and a reply to it threads", async () => {
    const sent: MirrorMessage[] = [];
    let n = 0;
    const a: MirrorAdapter = {
      platform: "cliq",
      capabilities: { edit: true, customSender: true },
      post: async (_t, m) => (sent.push(m), `${2000 + ++n}_1`),
      edit: async () => true,
    };
    const t = setup({ adapter: a });
    const mk = (authorId: string, authorName: string, text: string) =>
      t.store.addRoomPost({
        projectId: t.project.id,
        authorKind: "person",
        authorId,
        authorName,
        sessionId: null,
        kind: "message",
        level: "room",
        text,
        toSessionId: null,
        at: Date.now(),
      });
    t.room.emit("post", mk("owner", "Sib", "from the owner"));
    const asha = mk("m-asha", "Asha", "from asha");
    t.room.emit("post", asha);
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[0]!.sender).toEqual({ kind: "person", name: "Sib", self: true });
    expect(sent[1]!.sender).toEqual({ kind: "person", name: "Asha \u00b7 via Squeak" });
    // Someone answers Asha's message in Cliq: the answer lands as a reply in her thread, not to a Duck.
    const out = await t.running!.service.receive(msg({ replyToId: "2002_1", messageId: "6_1", text: "agreed" }));
    expect(out).toMatchObject({ ok: true });
    expect(t.posted.at(-1)).toMatchObject({ threadOf: asha.id, text: "agreed" });
  });
});

describe("edits, deletes and mentions from Cliq", () => {
  const members: MirrorMembersPort = {
    memberOf: (_p, account) =>
      account === "owner"
        ? { memberId: "owner", role: "owner" }
        : account === "u-sam"
          ? { memberId: "m-sam", role: "member" }
          : account === "u-vik"
            ? { memberId: "m-vik", role: "viewer" }
            : null,
    policyOf: () => DEFAULT_POLICY,
  };
  const sam = (over: Partial<CliqRoomMessage> = {}) =>
    msg({ userId: "9002", name: "Sam", accountId: "u-sam", ...over });
  const text = (t: ReturnType<typeof setup>, id: string) => t.store.roomPostById(id)!;

  it("an edit in Cliq edits the same Room post, for its own author only", async () => {
    const t = setup({ members });
    await t.running!.service.receive(sam({ messageId: "1_1", text: "first" }));
    const id = "mx:cliq:1_1";
    expect(await t.running!.service.receive(sam({ messageId: "1_1", text: "better", action: "edited" }))).toMatchObject(
      {
        ok: true,
      },
    );
    expect(text(t, id).text).toBe("better");
    // Another linked Member editing Sam's message in Cliq (Cliq lets only the author, but never trust it): refused.
    const other = await t.running!.service.receive(
      msg({ userId: "9003", name: "Vik", accountId: "u-x", messageId: "1_1", text: "hijack", action: "edited" }),
    );
    expect(other).toMatchObject({ ok: false });
    expect(text(t, id).text).toBe("better");
    // The Owner's own account cannot rewrite Sam's post through an edit either.
    const owner = await t.running!.service.receive(msg({ messageId: "1_1", text: "mine now", action: "edited" }));
    expect(owner).toMatchObject({ ok: false, reason: "rejected" });
    expect(text(t, id).text).toBe("better");
  });

  it("a delete in Cliq makes the Room post a tombstone, and replies keep their parent", async () => {
    const t = setup({ members });
    await t.running!.service.receive(sam({ messageId: "2_1", text: "oops" }));
    expect(await t.running!.service.receive(sam({ messageId: "2_1", text: "", action: "deleted" }))).toMatchObject({
      ok: true,
    });
    const row = text(t, "mx:cliq:2_1");
    expect(row.deletedAt).not.toBeNull();
    expect(row.text).toBe("");
    // Deleting twice is a no-op, not an error.
    expect(await t.running!.service.receive(sam({ messageId: "2_1", text: "", action: "deleted" }))).toMatchObject({
      ok: true,
    });
  });

  it("a message the Room sent as someone else, or as a Duck, is not changed from Cliq; the Owner's own post follows (ADR 0017)", async () => {
    const t = setup({ members });
    const post = (authorKind: "person" | "agent", authorId: string, ext: string) => {
      const row = t.store.addRoomPost({
        projectId: t.project.id,
        authorKind,
        authorId,
        authorName: "X",
        sessionId: null,
        kind: "message",
        level: "room",
        text: "typed in the Mac",
        toSessionId: null,
        at: Date.now(),
      });
      t.mstore.setMessage("cliq", t.project.id, row.id, ext);
      return row;
    };
    const duck = post("agent", "s1", "3_1");
    const member = post("person", "m-other", "3_2");
    for (const ext of ["3_1", "3_2"]) {
      expect(await t.running!.service.receive(msg({ messageId: ext, text: "x", action: "edited" }))).toMatchObject({
        ok: false,
      });
      expect(await t.running!.service.receive(msg({ messageId: ext, text: "", action: "deleted" }))).toMatchObject({
        ok: false,
      });
    }
    expect(text(t, duck.id).text).toBe("typed in the Mac");
    expect(text(t, member.id).text).toBe("typed in the Mac");
    const own = post("person", "owner", "3_3");
    expect(await t.running!.service.receive(msg({ messageId: "3_3", text: "edited", action: "edited" }))).toMatchObject(
      {
        ok: true,
      },
    );
    expect(text(t, own.id).text).toBe("edited");
  });

  it("edits from someone not linked, or a Viewer, change nothing", async () => {
    const t = setup({ members });
    await t.running!.service.receive(sam({ messageId: "4_1", text: "mine" }));
    expect(
      await t.running!.service.receive(msg({ userId: "555", messageId: "4_1", text: "x", action: "edited" })),
    ).toMatchObject({
      ok: false,
      reason: "not-linked",
    });
    expect(
      await t.running!.service.receive(
        msg({ userId: "556", accountId: "u-vik", messageId: "4_1", text: "x", action: "edited" }),
      ),
    ).toMatchObject({ ok: false, reason: "refused" });
    expect(text(t, "mx:cliq:4_1").text).toBe("mine");
  });

  it("the host's inbound handler carries the action", async () => {
    const t = setup({ members });
    await handleMirrorInbound(t.running!, {
      kind: "room",
      chatId: "CT_1",
      messageId: "5_1",
      orgId: "o",
      userId: "9002",
      name: "Sam",
      text: "one",
      sentAt: Date.now(),
      accountId: "u-sam",
    });
    const out = await handleMirrorInbound(t.running!, {
      kind: "room",
      chatId: "CT_1",
      messageId: "5_1",
      orgId: "o",
      userId: "9002",
      name: "Sam",
      text: "two",
      sentAt: Date.now(),
      accountId: "u-sam",
      action: "edited",
    });
    expect(out).toMatchObject({ ok: true });
    expect(text(t, "mx:cliq:5_1").text).toBe("two");
  });

  it("a Cliq mention of a person Squeak has heard becomes the Room's @Name; Duck names stay as typed", async () => {
    const people = new PeopleBook();
    people.remember("Asha", "777");
    const received: string[] = [];
    const t = setup();
    const service = new CliqMirrorService({
      store: t.mstore,
      mirror: {
        receive: (m) => (received.push(m.text), { ok: true, postId: "x", duplicate: false }),
        edit: (m) => (received.push(m.text), { ok: true, postId: "x", duplicate: false }),
        remove: () => ({ ok: true, postId: "x", duplicate: false }),
      },
      ownerId: OWNER,
      postById: () => null,
      people,
    });
    await service.receive(msg({ messageId: "6_1", text: "{@777} look, and @Pip too, {@000} as well" }));
    await service.receive(msg({ messageId: "6_2", text: "{@777} again", action: "edited" }));
    expect(received).toEqual(["@Asha look, and @Pip too, @someone as well", "@Asha again"]);
  });
});

describe("the Owner's echo is dropped by id, never by words", () => {
  function service() {
    const t = setup();
    const echoes = new EchoGuard();
    const received: unknown[] = [];
    const svc = new CliqMirrorService({
      store: t.mstore,
      mirror: {
        receive: (m) => (received.push(m), { ok: true, postId: "x", duplicate: false }),
        edit: () => ({ ok: true, postId: "x", duplicate: false }),
        remove: () => ({ ok: true, postId: "x", duplicate: false }),
      },
      ownerId: OWNER,
      postById: () => null,
      echoes,
    });
    return { svc, echoes, received };
  }

  it("imports an Owner message with the same words as a post of ours, and drops the real echo by its id", async () => {
    const { svc, echoes, received } = service();
    echoes.own("2000_1");
    expect(await svc.receive(msg({ text: "ship it", messageId: "2000_2" }))).toMatchObject({ ok: true });
    expect(received).toHaveLength(1);
    expect(await svc.receive(msg({ text: "ship it", messageId: "2000_1" }))).toMatchObject({
      ok: false,
      reason: "ignored",
    });
    expect(received).toHaveLength(1);
  });

  it("holds an Owner message while a post of ours is still going out, then drops the echo once its id is known", async () => {
    const { svc, echoes, received } = service();
    echoes.begin();
    // The echo beats the answer: not decided, not lost.
    expect(await svc.receive(msg({ text: "ship it", messageId: "2000_1" }))).toMatchObject({
      ok: false,
      reason: "retry",
    });
    expect(received).toHaveLength(0);
    echoes.own("2000_1");
    echoes.end();
    expect(await svc.receive(msg({ text: "ship it", messageId: "2000_1" }))).toMatchObject({
      ok: false,
      reason: "ignored",
    });
    // A real message of the Owner's, held the same way, is imported on the retry.
    echoes.begin();
    expect(await svc.receive(msg({ text: "ship it", messageId: "2000_9" }))).toMatchObject({ reason: "retry" });
    echoes.end();
    expect(await svc.receive(msg({ text: "ship it", messageId: "2000_9" }))).toMatchObject({ ok: true });
    expect(received).toHaveLength(1);
  });

  it("tells the daemon what the host decided: held means retry, ignored carries its reason, done is done", async () => {
    const answer = (a: Record<string, unknown>) =>
      mirrorHooks(async () => a).onRoom({
        id: "d",
        kind: "room",
        arg: "",
        msgid: null,
        body: "hi",
        userId: OWNER,
        sentAt: 5,
        room: { chatId: "CT_1", channelId: "P1", orgId: "o", name: "Sib", messageId: "1_2", replyToId: null },
      });
    await expect(answer({ ok: true })).resolves.toBeUndefined();
    await expect(answer({ ok: false, reason: "retry", message: "x" })).rejects.toThrow();
    await expect(answer({ ok: false, reason: "ignored", message: "too old" })).resolves.toEqual({ ignored: "too old" });
    await expect(answer({ ok: false, reason: "not-member" })).resolves.toEqual({ ignored: "not-member" });
  });
});

describe("a quote-reply in Cliq", () => {
  function recordingSetup() {
    const sent: MirrorMessage[] = [];
    let n = 0;
    const a: MirrorAdapter = {
      platform: "cliq",
      capabilities: { edit: true, customSender: true },
      post: async (_t, m) => {
        sent.push(m);
        return `${1000 + ++n}_1`;
      },
      edit: async () => true,
    };
    return { sent, t: setup({ adapter: a }) };
  }

  it("lands in the Room thread of the post it quotes", async () => {
    const { sent, t } = recordingSetup();
    const root = t.store.addRoomPost({
      projectId: t.project.id,
      authorKind: "person",
      authorId: "owner",
      authorName: "Sib",
      sessionId: null,
      kind: "message",
      level: "room",
      text: "kick off the plan",
      toSessionId: null,
      at: Date.now(),
    });
    t.room.emit("post", root);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const quoted = t.mstore.externalIdOf("cliq", t.project.id, root.id)!;
    const heard = await t.running!.service.receive(msg({ messageId: "3000_7", replyToId: quoted, text: "agreed" }));
    expect(heard).toMatchObject({ ok: true });
    expect(t.posted.at(-1)).toMatchObject({ threadOf: root.id, text: "agreed" });
  });

  it("stays a normal post when the quoted message is not one the Room has", async () => {
    const { t } = recordingSetup();
    const heard = await t.running!.service.receive(msg({ messageId: "3000_8", replyToId: "999_999", text: "hmm" }));
    expect(heard).toMatchObject({ ok: true });
    const post = t.posted.at(-1)!;
    expect(post.text).toBe("hmm");
    expect(post.threadOf).toBeUndefined();
    expect(post.replyTo).toBeUndefined();
  });
});

describe("history reconcile", () => {
  const FIVE_MIN = 5 * 60_000;
  const row = (over: Partial<HistoryMessage> = {}): HistoryMessage => ({
    id: "1796628000000 111",
    time: String(Date.now() - FIVE_MIN),
    senderId: OWNER,
    senderName: "Sib",
    senderType: "user",
    text: "missed while the Mac slept",
    chatType: "channel",
    parentMessageId: "",
    ...over,
  });
  function rig(history: HistoryMessage[], ready?: () => boolean) {
    const t = setup();
    const run = vi.fn(async (_: string, fields: Record<string, string>) =>
      fields.discover ? { ok: true, historyThreads: [] } : { ok: true, history },
    );
    const echoes = new EchoGuard();
    const reconciler = new CliqReconciler({
      bridge: { run } as never,
      store: t.mstore,
      service: t.running!.service,
      echoes,
      ownerId: OWNER,
      ...(ready ? { ready } : {}),
    });
    return { t, run, reconciler, echoes };
  }

  it("imports a missed person message exactly once, through the live path, and skips the bot's and already-mirrored ones", async () => {
    const { t, run, reconciler } = rig([
      row(),
      row({ id: "1796628000001 222", senderType: "bot", senderId: "bot1", text: "a card" }),
      row({ id: "1796628000002 333", text: "already here" }),
    ]);
    t.mstore.setMessage("cliq", t.project.id, "mx:cliq:1796628000002_333", "1796628000002_333");
    const first = await reconciler.trigger("manual");
    expect(first).toMatchObject({ imported: 1, skipped: 2, refused: 0, failed: 0 });
    expect(t.posted.map((p) => p.id)).toEqual(["mx:cliq:1796628000000_111"]);
    expect(t.posted[0]).toMatchObject({ text: "missed while the Mac slept", author: { kind: "person", id: "owner" } });
    expect(run).toHaveBeenCalledWith("history", expect.objectContaining({ chat: "CT_1", limit: "100" }));
    const again = await reconciler.trigger("manual");
    expect(again.imported).toBe(0);
    expect(t.posted).toHaveLength(1);
  });

  it("reads no history while the pasted handler is stale, and imports once it is current", async () => {
    let current = false;
    const { t, run, reconciler } = rig([row()], () => current);
    expect(await reconciler.trigger("start")).toMatchObject({ imported: 0, failed: 0 });
    expect(run).not.toHaveBeenCalled();
    current = true;
    expect(await reconciler.trigger("version")).toMatchObject({ imported: 1 });
    expect(t.posted).toHaveLength(1);
  });

  it("leaves a message that is too new to the live path, and one of our own posts", async () => {
    const { t, reconciler, echoes } = rig([
      row({ time: String(Date.now() - 5_000) }),
      row({ id: "1796628000003 444", text: "our post" }),
    ]);
    echoes.own("1796628000003_444");
    expect(await reconciler.trigger("manual")).toMatchObject({ imported: 0, skipped: 1 });
    expect(t.posted).toHaveLength(0);
  });

  it("runs the outbound hook after every trigger, and reads nothing while an Owner post is in flight", async () => {
    const { run, reconciler, echoes } = rig([]);
    const seen: string[] = [];
    reconciler.onReconcile((reason) => void seen.push(reason));
    await reconciler.trigger("version");
    expect(seen).toEqual(["version"]);
    echoes.begin();
    run.mockClear();
    await reconciler.trigger("timer");
    expect(run).not.toHaveBeenCalled();
    expect(seen).toEqual(["version", "timer"]);
  });

  it("the daemon's version-change record triggers a pass on the host's reconciler", async () => {
    const t = setup();
    const trigger = vi.spyOn(t.running!.reconciler, "trigger").mockResolvedValue({
      imported: 0,
      skipped: 0,
      refused: 0,
      failed: 0,
    });
    expect(await handleMirrorInbound(t.running!, { kind: "reconcile" })).toEqual({ ok: true });
    expect(trigger).toHaveBeenCalledWith("version");
  });
});

describe("the Member gate is wired into the Cliq mirror", () => {
  const members: MirrorMembersPort = {
    memberOf: (_pond, account) => (account === "acct-asha" ? { memberId: "m-asha", role: "member" } : null),
    policyOf: () => DEFAULT_POLICY,
  };
  const ashaSays = (text: string) => msg({ userId: "zu-asha", name: "Asha", accountId: "acct-asha", text });

  it("a Member's 'make it a task' from Cliq runs through withMemberPost with their origin", async () => {
    const seen: Array<{ postId: string; memberId: string; name: string }> = [];
    const t = setup({
      members,
      tasks: {
        withMemberPost: (postId, origin, fn) => {
          seen.push({ postId, memberId: origin.memberId, name: origin.name });
          return fn();
        },
      },
    });
    const r = await t.running!.service.receive(ashaSays("make it a task: fix the footer"));
    expect(r.ok).toBe(true);
    expect(seen).toEqual([{ postId: expect.stringMatching(/^mx:cliq:/), memberId: "m-asha", name: "Asha" }]);
    expect(t.posted).toHaveLength(1);
  });

  it("the shared quota is the one the Member's post takes a slot from", async () => {
    const take = vi.fn(() => false);
    const t = setup({ members, memberSlots: { take } });
    const r = await t.running!.service.receive(ashaSays("hello"));
    expect(take).toHaveBeenCalledWith(`${t.project.id}:m-asha`, undefined);
    expect(r).toMatchObject({ ok: false, reason: "refused" });
    expect(t.posted).toHaveLength(0);
  });
});

describe("the PeopleBook is passed in, not a module default", () => {
  const env = { webhookUrl: WEBHOOK, secret: SECRET, ownerId: OWNER };

  it("a restart still resolves @Owner: the book reads the storage and the seed the host passed", () => {
    const saved = new Map<string, string>();
    const people = {
      storage: {
        load: () => [...saved].map(([name, id]) => ({ name, id })),
        save: (name: string, id: string) => void saved.set(name, id),
      },
      seed: () => [{ name: "Owner", id: OWNER }],
    };
    const first = buildCliqMirrorParts(env, { people });
    first.people.remember("Asha", "zu-asha");
    // A restart: a new set of parts, the same storage and seed.
    const second = buildCliqMirrorParts(env, { people });
    expect(second.people.nameOf(OWNER)).toBe("Owner");
    expect(second.people.nameOf("zu-asha")).toBe("Asha");
    expect(second.people.names().map((n) => n.id)).toEqual(expect.arrayContaining([OWNER, "zu-asha"]));
  });

  it("two mirrors do not share a book: with nothing passed the book starts empty", () => {
    buildCliqMirrorParts(env, { people: { seed: () => [{ name: "Owner", id: OWNER }] } });
    expect(buildCliqMirrorParts(env).people.names()).toEqual([]);
  });
});

describe("a Cliq message the handler cut", () => {
  it("the Room post says it was cut, for a new message and for an edit", async () => {
    const t = setup();
    const heard = async (extra: Record<string, unknown>) =>
      await handleMirrorInbound(t.running!, {
        kind: "room",
        chatId: "CT_1",
        messageId: "1796628054042_22806560652",
        orgId: "org1",
        userId: OWNER,
        name: "Sib",
        text: "the first 4000 characters",
        ...extra,
      });
    expect(await heard({ truncated: true })).toMatchObject({ ok: true });
    expect(t.posted[0]!.text).toBe(`the first 4000 characters${CUT_NOTE}`);
    expect(CUT_NOTE).toBe(" … (cut in Cliq)");
    // A whole message is posted as it was.
    await heard({ messageId: "1796628054042_22806560999" });
    expect(t.posted[1]!.text).toBe("the first 4000 characters");
  });

  it("the host forwards the flag from the inbox record", async () => {
    const sent: Record<string, unknown>[] = [];
    const hooks = mirrorHooks(async (body) => (sent.push(body), { ok: true }));
    await hooks.onRoom({
      id: "1",
      kind: "room",
      arg: "",
      msgid: null,
      body: "cut text",
      userId: OWNER,
      sentAt: 1,
      room: {
        chatId: "CT_1",
        channelId: "P",
        orgId: "o",
        name: "Sib",
        messageId: "1_1",
        replyToId: null,
        truncated: true,
      },
    });
    expect(sent[0]).toMatchObject({ kind: "room", truncated: true });
  });
});
