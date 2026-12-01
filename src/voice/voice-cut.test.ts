// Regression for the voice cut (05.21): talk mode and pick by voice are gone, and whatever used to enter them takes the
// keypad path (the one an older Mac or add-on always had). Must not test the removed modules: they no longer exist.
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FakeRtdb } from "../remote/fake-rtdb.js";
import { generateChannel } from "../remote/remote-crypto.js";
import { RtdbRest } from "../remote/rtdb-rest.js";
import { handleIncoming, type InboundDependencies } from "./inbound-flow.js";
import { MemoInbox, type MemoInboxDependencies } from "./memo-inbox.js";
import {
  dirPath,
  downPath,
  newMessageId,
  readDirectory,
  readDown,
  readUp,
  sealDirectory,
  sealDown,
  sealUp,
  upPath,
  type DirectoryDoc,
  type DownMessage,
  type UpMessage,
} from "./memo-protocol.js";
import type { IncomingCall, PhoneCall } from "./phone.js";

const NOW = 1_800_000_000_000;

describe("the wire no longer knows talk or pick", () => {
  const { key } = generateChannel();
  const upBody = (extra: Record<string, unknown>) => ({ v: 1, id: "m1", at: NOW, expiresAt: NOW + 60_000, ...extra });

  it("refuses a `talk` or `pick` up message as not a voice message, with or without audio", () => {
    const audio = Buffer.from("opus").toString("base64");
    const bodies = [
      { kind: "talk", dirVersion: "v1", choice: 1, phase: "say", audio },
      { kind: "talk", dirVersion: "v1", choice: 1, phase: "hold", callId: "call-1234", audio: "" },
      { kind: "pick", dirVersion: "v1", menu: "workspaces", audio },
    ];
    for (const body of bodies) {
      const doc = sealUp(key, upBody(body) as unknown as UpMessage);
      expect(readUp(key, "m1", doc, NOW), String(body.kind)).toEqual({ ok: false, reason: "not a voice message" });
    }
  });

  it("reads no `talk` or `pick` reply, and drops the new chat's `hold`", () => {
    const down = (body: Record<string, unknown>): DownMessage | null =>
      readDown(key, "d1", sealDown(key, { v: 1, id: "d1", at: NOW, ...body } as unknown as DownMessage));
    expect(down({ status: "talk", text: "Okay.", next: "end" })).toBeNull();
    expect(down({ status: "pick", heard: "squeak", choice: 1 })).toBeNull();
    const started = down({ status: "newchat", outcome: "started", text: "Started.", hold: true });
    expect(started).toMatchObject({ status: "newchat", outcome: "started" });
    expect(started).not.toHaveProperty("hold");
  });

  it("ignores `talk` and `pickByVoice` in a list an older Mac published", () => {
    const old = {
      v: 1,
      at: NOW,
      version: "v1",
      caller: "35210",
      items: [{ n: 1, label: "squeak" }],
      ask: true,
      talk: true,
      pickByVoice: true,
    } as unknown as DirectoryDoc;
    const read = readDirectory(key, sealDirectory(key, old), NOW);
    expect(read).toMatchObject({ ask: true });
    expect(read).not.toHaveProperty("talk");
    expect(read).not.toHaveProperty("pickByVoice");
  });
});

describe("the Mac no longer offers to talk or to take menu answers by voice", () => {
  const { channelId: channel, key } = generateChannel();
  let db: FakeRtdb;
  let store: RtdbRest;
  let inbox: MemoInbox;

  beforeEach(async () => {
    db = new FakeRtdb();
    store = new RtdbRest(await db.start());
    // The two dependencies are gone from the type; an old wiring that still passes them changes nothing.
    const stale = {
      converse: async () => ({ intent: "answer", spoken: "x" }),
      pickByVoice: () => true,
      hold: { supported: () => true, state: () => "working", ended: () => "", peek: () => "" },
    };
    inbox = new MemoInbox({
      store,
      channel,
      key,
      transcriber: { transcribe: async () => "is the build passing" },
      targets: () => [{ target: "c1", label: "squeak voice", workspace: null }],
      canSend: () => true,
      send: async () => ({ status: "started", via: "conductor", delivery: "sent" }) as never,
      caller: () => "35210",
      describe: () => "x",
      answer: async () => "y",
      note: () => undefined,
      now: () => NOW,
      ...stale,
    } as unknown as MemoInboxDependencies);
  });
  afterEach(async () => {
    inbox.stop();
    await db.stop();
  });

  it("publishes `ask` but never `talk` or `pickByVoice`", async () => {
    await inbox.publish();
    const dir = readDirectory(key, (await store.get(dirPath(channel)))!, NOW);
    expect(dir).toMatchObject({ ask: true });
    expect(dir).not.toHaveProperty("talk");
    expect(dir).not.toHaveProperty("pickByVoice");
  });

  it("answers a `talk` or `pick` that still arrives with nothing at all (it is dropped, never run)", async () => {
    await inbox.publish();
    const { version } = readDirectory(key, (await store.get(dirPath(channel)))!, NOW)!;
    for (const body of [
      { kind: "talk", dirVersion: version, choice: 1, phase: "say", audio: Buffer.from("opus").toString("base64") },
      { kind: "pick", dirVersion: version, menu: "chats", audio: Buffer.from("opus").toString("base64") },
    ]) {
      const id = newMessageId();
      await store.set(
        upPath(channel, id),
        sealUp(key, { v: 1, id, at: NOW, expiresAt: NOW + 60_000, ...body } as never),
      );
      await inbox.pass();
      expect(await store.get(downPath(channel, id)), body.kind).toBeNull();
    }
  });
});

class FakeCall implements PhoneCall {
  open = true;
  readonly peer = "35210";
  readonly closed = new Promise<void>(() => undefined);
  said: string[] = [];
  redactKeys = false;
  recorded = 0;
  constructor(private keys: Array<string | null>) {}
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
  async record(): Promise<null> {
    this.recorded += 1;
    return null;
  }
  async hangup(): Promise<void> {
    this.open = false;
  }
}

describe("a call in that used to enter pick or talk takes the keypad path", () => {
  // The path chosen: the keypad, exactly what a Mac with no `talk` and no `pickByVoice` gets. Why: it is the one flow every
  // old Mac and add-on already runs, so there is nothing new to get wrong, and it needs no model, no listening and no match.
  const staleList = {
    v: 1,
    at: NOW,
    version: "v1",
    caller: "35210",
    ask: true,
    talk: true,
    pickByVoice: true,
    items: [],
    workspaces: [
      {
        n: 1,
        label: "squeak",
        chats: [
          { n: 1, label: "squeak · voice", choice: 1 },
          { n: 2, label: "blume · hub", choice: 2 },
        ],
      },
    ],
  } as unknown as DirectoryDoc;

  it("says the keypad menus and the action menu, listens to no one, and never reaches the Mac for a pick or a talk turn", async () => {
    const call = new FakeCall(["1", "2", "0"]);
    const reached: string[] = [];
    const incoming: IncomingCall = {
      peer: "35210",
      uri: "sip:35210@pbx",
      answer: async () => call,
      reject: async () => undefined,
    };
    const deps = {
      pin: () => null,
      directory: async () => staleList,
      encode: async () => Buffer.from("opus"),
      uplink: {
        memo: async () => null,
        send: async () => null,
        ask: async () => null,
        status: async () => {
          reached.push("status");
          return null;
        },
        // Neither exists on the interface any more: a flow that still called them would throw here.
        pick: async () => {
          reached.push("pick");
          return null;
        },
        talk: async () => {
          reached.push("talk");
          return null;
        },
      },
      talk: async () => {
        reached.push("talk-flow");
        return "ended" as const;
      },
    } as unknown as InboundDependencies;
    await handleIncoming(incoming, deps);
    const said = call.said.join(" | ");
    expect(said).toContain("Which workspace? Press 1 for squeak.");
    expect(said).toContain("Press 1 for squeak · voice. Press 2 for blume · hub.");
    expect(said).toContain("blume · hub. Press 9 to say a message or ask a question, or 0 to hear where it stands.");
    expect(said).not.toContain("Go ahead: ask me about it");
    expect(said).not.toContain("You can also press a number");
    expect(call.recorded).toBe(0);
    expect(reached).toEqual(["status"]);
  });
});
