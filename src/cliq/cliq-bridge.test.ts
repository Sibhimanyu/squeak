import { describe, expect, it, vi } from "vitest";

import {
  BridgeError,
  CliqBridge,
  RelayResultTransport,
  ResultWaiter,
  botNameFrom,
  incomingUrlFrom,
  HISTORY_OP,
  parseBridgeResult,
  type BridgeTransport,
} from "./cliq-bridge.js";
import { signCliqBox } from "./inbox.js";

const SECRET = "s".repeat(64);
const WEBHOOK = "https://cliq.zoho.in/api/v2/bots/squeakbot/message?zapikey=KEY123";

describe("incomingUrlFrom and botNameFrom", () => {
  it("turns the one-way /message URL into the bot's /incoming URL, same key", () => {
    expect(incomingUrlFrom(WEBHOOK).href).toBe("https://cliq.zoho.in/api/v2/bots/squeakbot/incoming?zapikey=KEY123");
    expect(botNameFrom(WEBHOOK)).toBe("squeakbot");
  });

  it("refuses a host that is not Cliq", () => {
    expect(() => incomingUrlFrom("https://evil.example/api/v2/bots/b/message?zapikey=k")).toThrow(/Zoho Cliq/);
  });
});

describe("CliqBridge signing", () => {
  it("signs the exact box text with the relay secret and stamps id, op and time", async () => {
    const sent: Array<{ box: string; sig: string; id: string }> = [];
    const transport: BridgeTransport = {
      execute: async (c) => (sent.push(c), { ok: true }),
    };
    const bridge = new CliqBridge({ secret: SECRET, transport, now: () => 1_000, newId: () => "cmd1" });
    await bridge.run("send", { channel: "chan", text: "hi", name: "Pip" });
    const [c] = sent;
    expect(c!.id).toBe("cmd1");
    expect(JSON.parse(c!.box)).toEqual({ op: "send", id: "cmd1", at: 1000, channel: "chan", text: "hi", name: "Pip" });
    expect(c!.sig).toBe(signCliqBox(SECRET, c!.box));
  });

  it("throws the handler's own error when it answers not-ok", async () => {
    const bridge = new CliqBridge({
      secret: SECRET,
      transport: { execute: async () => ({ ok: false, error: "bad signature" }) },
    });
    await expect(bridge.run("ping")).rejects.toThrow("bad signature");
  });
});

describe("parseBridgeResult", () => {
  it("reads a ping's connection answer, and leaves it out when the handler sent none", () => {
    expect(parseBridgeResult('{"ok":true,"connection":true}')).toEqual({ ok: true, connection: true });
    expect(parseBridgeResult('{"ok":true,"connection":false}')).toEqual({ ok: true, connection: false });
    expect(parseBridgeResult('{"ok":true}')).toEqual({ ok: true });
  });

  it("reads whether the bot was added to the channel and whether threads took", () => {
    expect(parseBridgeResult('{"ok":true,"bot_added":true,"threads":false}')).toEqual({
      ok: true,
      botAdded: true,
      threads: false,
    });
    expect(parseBridgeResult('{"ok":true,"bot_added":"false"}')).toEqual({ ok: true, botAdded: false });
    expect(parseBridgeResult('{"ok":true}')).not.toHaveProperty("botAdded");
  });

  it("reads ok and a created channel", () => {
    const r = parseBridgeResult(JSON.stringify({ ok: true, chat_id: "CT_1", unique_name: "squeakpond" }));
    expect(r).toEqual({ ok: true, chatId: "CT_1", uniqueName: "squeakpond" });
  });

  it("reads a batch's results in order, an old integer version as none", () => {
    const r = parseBridgeResult(
      JSON.stringify({
        ok: true,
        v: 5,
        results: [
          { ok: true, message_id: "1_2" },
          { ok: false, error: "Cliq refused the post" },
        ],
      }),
    );
    expect(r.results).toEqual([
      { ok: true, messageId: "1_2" },
      { ok: false, error: "Cliq refused the post" },
    ]);
    expect(r.v).toBe("legacy-5");
  });

  it("reads a REST post's message id and the handler's rest marker", () => {
    expect(parseBridgeResult('{"ok":true,"rest":true,"message_id":"1796693689711%2061526902127"}')).toEqual({
      ok: true,
      rest: true,
      messageId: "1796693689711%2061526902127",
    });
    // An older pasted handler ignores `send`: no marker.
    expect(parseBridgeResult('{"ok":true}')).not.toHaveProperty("rest");
  });

  it("finds a result one level down, and refuses what has no ok", () => {
    expect(parseBridgeResult({ output: { ok: true } })).toEqual({ ok: true });
    expect(() => parseBridgeResult("{}")).toThrow(BridgeError);
    expect(() => parseBridgeResult("<html>")).toThrow(/not JSON/);
    expect(parseBridgeResult({ ok: false, error: "no" })).toEqual({ ok: false, error: "no" });
  });
});

describe("RelayResultTransport HTTP handling", () => {
  const command = { id: "c1", box: '{"op":"ping"}', sig: "ab" };
  const make = (fetchImpl: unknown, waiter = new ResultWaiter(), ms?: number, wake?: () => void) =>
    new RelayResultTransport(incomingUrlFrom(WEBHOOK), waiter, fetchImpl as typeof fetch, ms, wake);

  it("posts {box, sig} as JSON and uses an HTTP body that carries a result", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ ok: true, chat_id: "CT_9" }), { status: 200 }));
    expect(await make(fetchImpl).execute(command)).toEqual({ ok: true, chatId: "CT_9" });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toContain("/incoming?zapikey=");
    expect(JSON.parse(init.body as string)).toEqual({ box: command.box, sig: command.sig });
  });

  it("waits for the relay record when Cliq answers only {user_ids}, and asks the inbox to poll", async () => {
    const waiter = new ResultWaiter();
    const wake = vi.fn();
    const fetchImpl = vi.fn(async () => new Response('{"user_ids":["1"]}', { status: 200 }));
    const pending = make(fetchImpl, waiter, 1000, wake).execute(command);
    await new Promise((r) => setTimeout(r, 5));
    expect(wake).toHaveBeenCalledTimes(1);
    waiter.deliver("c1", { ok: true, chatId: "CT_1" });
    expect(await pending).toEqual({ ok: true, chatId: "CT_1" });
  });

  it("never puts the webhook key in an error", async () => {
    const down = vi.fn(async () => {
      throw new Error("connect ECONNREFUSED https://cliq.zoho.in/...zapikey=KEY123");
    });
    const error = await make(down)
      .execute(command)
      .catch((e: Error) => e);
    expect((error as Error).message).not.toContain("KEY123");
    const bad = make(async () => new Response("no", { status: 500 }));
    await expect(bad.execute(command)).rejects.toThrow("Cliq returned 500");
  });
});

describe("RelayResultTransport (the fallback)", () => {
  it("waits for the result record keyed by the command id, even one that came first", async () => {
    const waiter = new ResultWaiter();
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }));
    const t = new RelayResultTransport(incomingUrlFrom(WEBHOOK), waiter, fetchImpl as unknown as typeof fetch, 1000);
    // The handler's relay record can land before the POST returns.
    waiter.deliver("c1", { ok: true, uniqueName: "x" });
    expect(await t.execute({ id: "c1", box: "{}", sig: "ab" })).toEqual({ ok: true, uniqueName: "x" });

    const pending = t.execute({ id: "c2", box: "{}", sig: "ab" });
    await Promise.resolve();
    await Promise.resolve();
    waiter.deliver("c2", { ok: true, chatId: "CT_2" });
    expect(await pending).toEqual({ ok: true, chatId: "CT_2" });
  });

  it("times out when no result comes", async () => {
    vi.useFakeTimers();
    try {
      const waiter = new ResultWaiter();
      const t = new RelayResultTransport(
        incomingUrlFrom(WEBHOOK),
        waiter,
        (async () => new Response("{}")) as unknown as typeof fetch,
        500,
      );
      const result = t.execute({ id: "c3", box: "{}", sig: "ab" }).catch((e: Error) => e);
      await vi.advanceTimersByTimeAsync(600);
      const error = (await result) as BridgeError;
      expect(error.message).toBe("Cliq did not answer in time");
      // The webhook took the command: the answer is lost, not the command.
      expect(error.answerLost).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("parses a history answer: messages with sender, time, text and thread info; rows without an id drop", () => {
    const result = parseBridgeResult(
      JSON.stringify({
        ok: true,
        history: [
          {
            id: "1790 22",
            time: 1790492118179,
            sender_id: "u1",
            sender_name: "Sib",
            sender_type: "user",
            text: "hi",
            chat_type: "thread",
            parent_message_id: "1790 11",
          },
          { id: "1790 23", time: "1790492118180", sender_name: "Squeak", sender_type: "bot", text: "hello" },
          { time: 1, text: "no id" },
        ],
      }),
    );
    expect(result.history).toEqual([
      {
        id: "1790 22",
        time: "1790492118179",
        senderId: "u1",
        senderName: "Sib",
        senderType: "user",
        text: "hi",
        chatType: "thread",
        parentMessageId: "1790 11",
      },
      {
        id: "1790 23",
        time: "1790492118180",
        senderId: "",
        senderName: "Squeak",
        senderType: "bot",
        text: "hello",
        chatType: "",
        parentMessageId: "",
      },
    ]);
    expect(HISTORY_OP).toBe("history");
    expect(parseBridgeResult('{"ok":true,"fallback":true}').fallback).toBe(true);
  });

  it("a result for another command id never satisfies a wait, by key or by the body's own cmdid", async () => {
    const waiter = new ResultWaiter();
    const pending = waiter.wait("mine", 1000);
    waiter.deliver("other", { ok: true, botAdded: true });
    waiter.deliver("mine", { ok: true, cmdId: "other", botAdded: true });
    waiter.deliver("", { ok: true });
    let settled = false;
    void pending.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    waiter.deliver("mine", { ok: true, cmdId: "mine", v: "abcabcabcabc" });
    expect(await pending).toMatchObject({ v: "abcabcabcabc" });
    expect(parseBridgeResult('{"ok":true,"v":"abcabcabcabc","cmdid":"c1","threads_on":false}')).toMatchObject({
      v: "abcabcabcabc",
      cmdId: "c1",
      threadsOn: false,
    });
  });
});

describe("CliqBridge.batch", () => {
  it("sends several ops as one signed command and hands back one item per op the handler ran", async () => {
    const sent: Array<{ box: string }> = [];
    const transport: BridgeTransport = {
      execute: async (c) => (
        sent.push(c),
        {
          ok: true,
          results: [
            { ok: true, messageId: "1_1" },
            { ok: true, messageId: "1_2" },
          ],
        }
      ),
    };
    const bridge = new CliqBridge({ secret: SECRET, transport });
    const out = await bridge.batch([
      { op: "send", fields: { channel: "c", text: "a" } },
      { op: "send", fields: { channel: "c", text: "b" } },
    ]);
    expect(sent).toHaveLength(1);
    const box = JSON.parse(sent[0]!.box) as { op: string; ops: string };
    expect(box.op).toBe("batch");
    expect(JSON.parse(box.ops)).toEqual([
      { op: "send", channel: "c", text: "a" },
      { op: "send", channel: "c", text: "b" },
    ]);
    expect(out.items.map((i) => i.messageId)).toEqual(["1_1", "1_2"]);
  });

  it("refuses an empty or oversized batch and a handler that answers no results (an old paste)", async () => {
    const bridge = new CliqBridge({ secret: SECRET, transport: { execute: async () => ({ ok: true }) } });
    await expect(bridge.batch([])).rejects.toThrow(/one to eight/);
    const nine = Array.from({ length: 9 }, () => ({ op: "send" as const, fields: {} }));
    await expect(bridge.batch(nine)).rejects.toThrow(/one to eight/);
    await expect(bridge.batch([{ op: "send", fields: {} }])).rejects.toThrow(/without results/);
  });
});
