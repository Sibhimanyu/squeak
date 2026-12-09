import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FakeRtdb } from "../remote/fake-rtdb.js";
import { generateChannel } from "../remote/remote-crypto.js";
import { RtdbRest } from "../remote/rtdb-rest.js";
import { handleIncoming, type InboundDependencies } from "./inbound-flow.js";
import { newChatPrompt } from "./prompts.js";
import { MemoInbox, type MemoInboxDependencies } from "./memo-inbox.js";
import { NEW_CHAT_SAYS } from "./prompts.js";
import {
  dirPath,
  downPath,
  newMessageId,
  readDirectory,
  readDown,
  readUp,
  sealUp,
  upPath,
  type DirectoryDoc,
  type DownMessage,
  type UpMessage,
} from "./memo-protocol.js";
import type { IncomingCall, PhoneCall } from "./phone.js";
import { NEW_CHAT_LEVEL_REFUSAL, NEW_CHAT_MODEL_GONE_REFUSAL, VoiceSettingsStore } from "./settings.js";
import type { Uplink } from "./uplink.js";

const { channelId: channel, key } = generateChannel();
const NOW = 1_800_000_000_000;

describe("the new chat messages (readUp, readDirectory, readDown)", () => {
  const read = (message: Record<string, unknown>, opts: { at?: number; sealKey?: string; now?: number } = {}) => {
    const id = "m1";
    const at = opts.at ?? NOW;
    const doc = sealUp(opts.sealKey ?? key, { v: 1, id, at, expiresAt: at + 60_000, ...message } as UpMessage);
    return readUp(key, id, doc, opts.now ?? NOW);
  };
  const newchat = { kind: "newchat", dirVersion: "v1", workspace: 2, audio: "QUJD" };
  const start = { kind: "start", memoId: "memo1" };

  it("accepts a well-formed newchat and start", () => {
    expect(read(newchat)).toMatchObject({ ok: true, message: { kind: "newchat", workspace: 2, dirVersion: "v1" } });
    expect(read(start)).toMatchObject({ ok: true, message: { kind: "start", memoId: "memo1" } });
    expect(read({ ...start, callId: "call-abc1", audio: "QUJD" })).toMatchObject({
      ok: true,
      message: { callId: "call-abc1", audio: "QUJD" },
    });
  });

  it("refuses what another key sealed, what expired, and what comes from the future", () => {
    for (const message of [newchat, start]) {
      expect(read(message, { sealKey: generateChannel().key })).toMatchObject({ ok: false });
      expect(read(message, { at: NOW - 3_600_000 })).toEqual({ ok: false, reason: "expired" });
      expect(read(message, { at: NOW + 3_600_000 })).toEqual({ ok: false, reason: "expired" });
    }
  });
});

describe("MemoInbox: a new chat from a call", () => {
  let db: FakeRtdb;
  let store: RtdbRest;
  let inbox: MemoInbox;
  let clock = NOW;
  let heard = "";
  let supported = true;
  let model: { id: string; level?: string; agent: "claude" | "codex"; label: string } | null = null;
  let startResult: { ok: true; sessionId: string } | { ok: false; reason: string } = { ok: true, sessionId: "sess-9" };
  const starts: Array<Parameters<NonNullable<MemoInboxDependencies["newChat"]>["start"]>[0]> = [];
  const sent: string[] = [];
  const notes: string[] = [];
  const traces: Array<[string, string]> = [];
  const known: Record<string, string> = { "ws-a": "cond-a", "ws-b": "cond-b" };

  beforeEach(async () => {
    db = new FakeRtdb();
    store = new RtdbRest(await db.start());
    clock = NOW;
    heard = "add a dark mode toggle";
    supported = true;
    model = null;
    startResult = { ok: true, sessionId: "sess-9" };
    starts.length = 0;
    sent.length = 0;
    notes.length = 0;
    traces.length = 0;
    inbox = new MemoInbox({
      store,
      channel,
      key,
      transcriber: { transcribe: async () => heard },
      targets: () => [
        { target: "c1", label: "chat one", workspace: "ws-a", workspaceLabel: "squeak" },
        { target: "c2", label: "chat two", workspace: "ws-b", workspaceLabel: "blume" },
        { target: "c3", label: "chat three", workspace: "/tmp/not-conductor", workspaceLabel: "elsewhere" },
      ],
      canSend: () => true,
      send: async (target, text) => {
        sent.push(`${target}:${text}`);
        return { status: "started", via: "conductor", delivery: "sent" } as never;
      },
      caller: () => "35210",
      note: (text) => notes.push(text),
      favorites: () => [{ n: 1, workspace: "ws-b", label: "blume" }],
      newChat: {
        supported: () => supported,
        workspaceId: (workspaceKey) => known[workspaceKey] ?? null,
        model: () => model,
        start: async (args) => {
          starts.push(args);
          return startResult;
        },
      },
      trace: (kind, text) => traces.push([kind, text]),
      now: () => clock,
    });
  });
  afterEach(async () => {
    inbox.stop();
    await db.stop();
  });

  async function directory(): Promise<DirectoryDoc> {
    const doc = await store.get(dirPath(channel));
    return readDirectory(key, doc!, clock)!;
  }
  async function upload(body: Record<string, unknown>, id = newMessageId()): Promise<DownMessage | null> {
    await store.set(
      upPath(channel, id),
      sealUp(key, { v: 1, id, at: clock, expiresAt: clock + 60_000, ...body } as UpMessage),
    );
    await inbox.pass();
    const doc = await store.get(downPath(channel, id));
    return doc ? readDown(key, id, doc) : null;
  }
  const audio = Buffer.from("opus").toString("base64");

  async function readBack(workspaceIndex = 1) {
    await inbox.publish();
    const dir = await directory();
    const id = newMessageId();
    const down = await upload({ kind: "newchat", dirVersion: dir.version, workspace: workspaceIndex, audio }, id);
    return { id, dir, down };
  }

  it("starts exactly once, with the chosen model and the words read back, on the keypad's yes", async () => {
    model = { id: "opus-5-5-1m", level: "high", agent: "claude", label: "Opus 5.5" };
    const { id } = await readBack(2);
    const down = await upload({ kind: "start", memoId: id });
    expect(down).toMatchObject({ status: "newchat", outcome: "started", text: expect.stringContaining("Started") });
    expect(starts).toEqual([
      {
        workspaceId: "cond-a",
        text: "add a dark mode toggle",
        model: { id: "opus-5-5-1m", agent: "claude", level: "high" },
      },
    ]);
    expect(notes[0]).toContain("Started by phone in squeak");
    // The same start again, or a start for the same read-back, runs nothing more.
    expect(await upload({ kind: "start", memoId: id })).toMatchObject({
      status: "refused",
      reason: NEW_CHAT_SAYS.gone,
    });
    expect(starts).toHaveLength(1);
  });

  it("does not start on a copy of the same start message", async () => {
    const { id } = await readBack(1);
    const startId = newMessageId();
    await upload({ kind: "start", memoId: id }, startId);
    // Putting the same document back (a replay) is dropped: its id was handled.
    await store.set(
      upPath(channel, startId),
      sealUp(key, { v: 1, id: startId, at: clock, expiresAt: clock + 60_000, kind: "start", memoId: id } as UpMessage),
    );
    await inbox.pass();
    expect(starts).toHaveLength(1);
  });

  it("starts nothing for a memo id it never read back, or for another workspace's list", async () => {
    await inbox.publish();
    expect(await upload({ kind: "start", memoId: "never-heard" })).toMatchObject({ status: "refused" });
    const dir = await directory();
    const stale = await upload({ kind: "newchat", dirVersion: "old-version", workspace: 1, audio });
    expect(stale).toMatchObject({ status: "refused", reason: NEW_CHAT_SAYS.stale });
    const beyond = await upload({ kind: "newchat", dirVersion: dir.version, workspace: 9, audio });
    expect(beyond).toMatchObject({ status: "refused", reason: NEW_CHAT_SAYS.stale });
    expect(starts).toEqual([]);
  });

  it("drops a read-back that aged out", async () => {
    const { id } = await readBack(1);
    clock += 11 * 60_000;
    expect(await upload({ kind: "start", memoId: id })).toMatchObject({
      status: "refused",
      reason: NEW_CHAT_SAYS.gone,
    });
    expect(starts).toEqual([]);
  });

  it("says a fixed sentence when the start fails, and traces the real reason", async () => {
    startResult = { ok: false, reason: "That workspace doesn't exist or is archived." };
    const { id } = await readBack(1);
    expect(await upload({ kind: "start", memoId: id })).toMatchObject({
      status: "refused",
      reason: "Your Mac could not start the chat.",
    });
    expect(traces.some(([kind, text]) => kind === "warn" && text.includes("archived"))).toBe(true);
    expect(notes).toEqual([]);
  });

  it("caps new chats per hour", async () => {
    let last: DownMessage | null = null;
    for (let i = 0; i < 7; i++) {
      const { id } = await readBack(1);
      last = await upload({ kind: "start", memoId: id });
    }
    expect(last).toMatchObject({ status: "refused", reason: NEW_CHAT_SAYS.limit });
    expect(starts).toHaveLength(6);
  });

  describe("a spoken yes or no", () => {
    it("asks again for something that is neither, then gives up", async () => {
      const { id } = await readBack(1);
      heard = "hmm what";
      expect(await upload({ kind: "start", memoId: id, audio })).toMatchObject({ outcome: "again" });
      expect(await upload({ kind: "start", memoId: id, audio })).toMatchObject({ outcome: "declined" });
      expect(starts).toEqual([]);
    });
  });
});

/* ------------------------------------------------------------------------------------------- the call */

class FakeCall implements PhoneCall {
  open = true;
  readonly peer = "35210";
  readonly closed = new Promise<void>(() => undefined);
  said: string[] = [];
  redactKeys = false;
  private recs: Array<{ durationMs: number; ended?: "key" | "limit" | "silence" | "no-speech" } | null>;
  constructor(
    private keys: Array<string | null>,
    records: Array<{ durationMs: number; ended?: "key" | "limit" | "silence" | "no-speech" } | null>,
  ) {
    this.recs = records;
  }
  async say(text: string): Promise<void> {
    this.said.push(text);
  }
  async key(): Promise<string | null> {
    const next = this.keys.shift();
    return next === undefined ? null : next;
  }
  async beep(): Promise<void> {
    this.said.push("<beep>");
  }
  async record(): Promise<{
    file: string;
    durationMs: number;
    ended: "key" | "limit" | "silence" | "no-speech";
  } | null> {
    const next = this.recs.shift();
    return next ? { file: "/tmp/new-chat.wav", durationMs: next.durationMs, ended: next.ended ?? "silence" } : null;
  }
  async hangup(): Promise<void> {
    this.open = false;
  }
}

const dir: DirectoryDoc = {
  v: 1,
  at: NOW,
  version: "v1",
  caller: "35210",
  items: [],
  workspaces: [
    { n: 1, label: "squeak", chats: [{ n: 1, label: "chat one", choice: 1 }], newChat: 1 },
    {
      n: 2,
      label: "blume",
      chats: [
        { n: 1, label: "chat two", choice: 2 },
        { n: 2, label: "chat three", choice: 3 },
      ],
      newChat: 2,
    },
    { n: 3, label: "empty", chats: [], newChat: 3 },
    { n: 4, label: "plain", chats: [{ n: 1, label: "chat four", choice: 4 }] },
  ],
};

function flow(
  call: FakeCall,
  options: { transcript?: DownMessage | null; startReply?: DownMessage | null; directory?: DirectoryDoc } = {},
) {
  const log = {
    newChats: [] as Array<{ workspace: number; dirVersion: string }>,
    starts: [] as Array<{ memoId: string; callId?: string | undefined; spoken: boolean }>,
    memos: 0,
    sends: 0,
    memoIds: [] as string[],
  };
  const transcript: DownMessage | null =
    options.transcript === undefined
      ? {
          v: 1,
          id: "x",
          at: 0,
          status: "transcript",
          text: "add a dark mode toggle",
          label: "blume",
          model: "Opus 5.5",
        }
      : options.transcript;
  const started: DownMessage = {
    v: 1,
    id: "s",
    at: 0,
    status: "newchat",
    outcome: "started",
    text: "Started. It's working on it. Goodbye.",
  };
  const uplink: Uplink = {
    memo: async () => {
      log.memos += 1;
      return null;
    },
    send: async () => {
      log.sends += 1;
      return null;
    },
    ask: async () => null,
    status: async () => null,
    newChat: async (memoId, workspace, dirVersion) => {
      log.memoIds.push(memoId);
      log.newChats.push({ workspace, dirVersion });
      return transcript;
    },
    start: async (memoId, opts) => {
      log.starts.push({ memoId, callId: opts.callId, spoken: opts.audio !== undefined });
      return options.startReply === undefined ? started : options.startReply;
    },
  };
  const incoming: IncomingCall = {
    peer: "35210",
    uri: "sip:35210@pbx",
    answer: async () => call,
    reject: async () => undefined,
  };
  const deps: InboundDependencies = {
    pin: () => null,
    directory: async () => options.directory ?? dir,
    uplink,
    encode: async () => Buffer.from("opus"),
  };
  return { incoming, deps, log };
}

describe("call in: a new chat", () => {
  const speech = { durationMs: 3000 };

  it("records, reads back with the model, and starts on the keypad's 1 (exactly once)", async () => {
    const call = new FakeCall(["2", "0", null, "1"], [speech, { durationMs: 200, ended: "no-speech" }]);
    const t = flow(call);
    await handleIncoming(t.incoming, t.deps);
    expect(call.said).toContain(newChatPrompt("blume"));
    expect(call.said).toContain(
      "I'll start a new chat in blume with Opus 5.5: add a dark mode toggle. Say yes to start it, or no.",
    );
    expect(t.log.newChats).toEqual([{ workspace: 2, dirVersion: "v1" }]);
    expect(t.log.starts).toHaveLength(1);
    expect(t.log.starts[0]).toMatchObject({ memoId: t.log.memoIds[0], spoken: false });
    expect(call.said.at(-1)).toBe("Started. It's working on it. Goodbye.");
    expect(t.log.sends).toBe(0);
    expect(t.log.memos).toBe(0);
  });

  it("starts nothing on a hash, whether pressed while it is read back or as the answer", async () => {
    const pressed = new FakeCall(["2", "0", "#"], [speech]);
    const a = flow(pressed);
    await handleIncoming(a.incoming, a.deps);
    expect(a.log.starts).toEqual([]);
    expect(pressed.said.at(-1)).toBe("Cancelled. Goodbye.");
    const spoken = new FakeCall(["2", "0", null], [speech, { durationMs: 300, ended: "key" }]);
    const b = flow(spoken);
    await handleIncoming(b.incoming, b.deps);
    expect(b.log.starts).toEqual([]);
    expect(spoken.said.at(-1)).toBe("Cancelled. Goodbye.");
  });

  it("says it is not sure when the start got no answer, and never sends it again", async () => {
    const call = new FakeCall(["2", "0", "1"], [speech]);
    const t = flow(call, { startReply: null });
    await handleIncoming(t.incoming, t.deps);
    expect(t.log.starts).toHaveLength(1);
    expect(call.said.at(-1)).toContain("not sure the chat was started");
  });

  it("says so, and starts nothing, when the Mac does not answer the recording", async () => {
    const call = new FakeCall(["2", "0"], [speech]);
    const t = flow(call, { transcript: null });
    await handleIncoming(t.incoming, t.deps);
    expect(t.log.starts).toEqual([]);
    expect(call.said.at(-1)).toContain("no chat was started");
  });

  it("speaks a refusal of the recording (an out-of-date list) and ends", async () => {
    const call = new FakeCall(["2", "0"], [speech]);
    const t = flow(call, {
      transcript: { v: 1, id: "x", at: 0, status: "refused", reason: "That list is out of date. Call again." },
    });
    await handleIncoming(t.incoming, t.deps);
    expect(call.said.slice(-2)).toEqual(["That list is out of date. Call again.", "Goodbye."]);
    expect(t.log.starts).toEqual([]);
  });
});

describe("the setting: New chats from calls use", () => {
  let file: string;
  const models = [
    { id: "opus-5-5-1m", levels: ["low", "medium", "high"] },
    { id: "haiku-4-5", levels: [] as string[] },
  ];
  beforeEach(() => {
    file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "squeak-nc-")), "voice-settings.json");
  });
  const store = (list = models) => new VoiceSettingsStore(file, Date.now, () => list);

  it("refuses a model this Mac does not offer, and a level the model does not take", () => {
    const s = store();
    expect(s.apply({ newChatModel: { id: "gpt-9" } })).toEqual({ ok: false, reason: NEW_CHAT_MODEL_GONE_REFUSAL });
    expect(s.apply({ newChatModel: { id: "opus-5-5-1m", level: "max" } })).toEqual({
      ok: false,
      reason: NEW_CHAT_LEVEL_REFUSAL,
    });
    expect(s.apply({ newChatModel: { id: "haiku-4-5", level: "low" } })).toEqual({
      ok: false,
      reason: NEW_CHAT_LEVEL_REFUSAL,
    });
    expect(s.settings.newChatModel).toBeUndefined();
  });
});
