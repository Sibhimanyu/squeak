import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FakeRtdb } from "../remote/fake-rtdb.js";
import { generateChannel } from "../remote/remote-crypto.js";
import { RtdbRest } from "../remote/rtdb-rest.js";
import { ASK_FAILED } from "./prompts.js";
import { MemoInbox, type MemoInboxDependencies } from "./memo-inbox.js";
import {
  dirPath,
  downPath,
  newMessageId,
  readDirectory,
  readDown,
  sealUp,
  upPath,
  type UpMessage,
} from "./memo-protocol.js";

const { channelId: channel, key } = generateChannel();

describe("MemoInbox: questions and status are read-only", () => {
  let db: FakeRtdb;
  let store: RtdbRest;
  let inbox: MemoInbox;
  let version = "";
  const sent: string[] = [];
  const canSendCalls: string[] = [];
  const notes: string[] = [];
  const asked: Array<{ target: string; question: string }> = [];
  let answer: (target: string, label: string, question: string) => Promise<string>;
  const clock = 1_800_000_000_000;

  const make = (extra: Partial<MemoInboxDependencies> = {}): MemoInbox =>
    new MemoInbox({
      store,
      channel,
      key,
      transcriber: { transcribe: async () => "is the build passing" },
      targets: () => [{ target: "c1", label: "squeak voice", workspace: null }],
      canSend: (target) => {
        canSendCalls.push(target);
        return true;
      },
      send: async (target, text) => {
        sent.push(`${target}:${text}`);
        return { status: "started", via: "conductor", delivery: "sent" } as never;
      },
      caller: () => "35210",
      note: (text) => notes.push(text),
      now: () => clock,
      ...extra,
    });

  beforeEach(async () => {
    db = new FakeRtdb();
    store = new RtdbRest(await db.start());
    sent.length = 0;
    canSendCalls.length = 0;
    notes.length = 0;
    asked.length = 0;
    answer = async (target, _label, question) => {
      asked.push({ target, question });
      return "Yes, it is passing.";
    };
    inbox = make({ describe: (_t, label) => `${label} is working.`, answer: (t, l, q) => answer(t, l, q) });
    await inbox.publish();
    version = readDirectory(key, (await store.get(dirPath(channel)))!, clock)!.version;
  });
  afterEach(async () => {
    inbox.stop();
    await db.stop();
  });

  async function upload(body: Record<string, unknown>) {
    const id = newMessageId();
    await store.set(
      upPath(channel, id),
      sealUp(key, { v: 1, id, at: clock, expiresAt: clock + 60_000, ...body } as UpMessage),
    );
    await inbox.pass();
    const doc = await store.get(downPath(channel, id));
    return doc ? readDown(key, id, doc) : null;
  }
  const memo = { kind: "memo", choice: 1, audio: Buffer.from("opus").toString("base64") };

  it("answers a question about the recording's words, sends nothing, and keeps the recording for a send", async () => {
    const heard = await upload({ ...memo, dirVersion: version });
    expect(heard?.status).toBe("transcript");
    const memoId = [...(inbox as unknown as { pending: Map<string, unknown> }).pending.keys()][0]!;
    const down = await upload({ kind: "ask", memoId });
    expect(down).toMatchObject({ status: "answer", text: "Yes, it is passing." });
    expect(asked).toEqual([{ target: "c1", question: "is the build passing" }]);
    expect(sent).toEqual([]);
    expect(canSendCalls).toEqual([]);
    expect(notes).toEqual([]);
    // Asked about, then sent: the same recording still works.
    expect(await upload({ kind: "send", memoId })).toMatchObject({ status: "sent" });
    expect(sent).toEqual(["c1:is the build passing"]);
  });

  it("says it could not answer when the model fails or takes too long, and still sends nothing", async () => {
    answer = async () => {
      throw new Error("boom");
    };
    await upload({ ...memo, dirVersion: version });
    const memoId = [...(inbox as unknown as { pending: Map<string, unknown> }).pending.keys()][0]!;
    expect(await upload({ kind: "ask", memoId })).toMatchObject({ status: "refused", reason: ASK_FAILED });
    expect(sent).toEqual([]);
  });
});
