import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { FleetStore } from "../fleet/fleet-store.js";
import { BridgeError, type BridgeOp, type BridgeResult } from "./cliq-bridge.js";
import { CliqStore } from "./cliq-store.js";
import { canonicalMessageId } from "./inbox.js";
import {
  CliqMirrorAdapter,
  PeopleBook,
  applyMentions,
  cliqTarget,
  parseCliqTarget,
  pickMessageId,
  splitForCliq,
} from "./cliq-mirror-adapter.js";
import { PermanentRefusal, PostAnswerLost, type MirrorMessage } from "../mirror/mirror-types.js";

const TARGET = cliqTarget("squeakpond", "CT_1");

function fakeBridge(answer: (op: BridgeOp, f: Record<string, string>) => BridgeResult | Error) {
  const calls: Array<{ op: BridgeOp; fields: Record<string, string> }> = [];
  return {
    calls,
    run: async (op: BridgeOp, fields: Record<string, string> = {}) => {
      calls.push({ op, fields });
      const r = answer(op, fields);
      if (r instanceof Error) throw r;
      // The real bridge throws when the handler answers not-ok.
      if (!r.ok) throw new BridgeError(r.error ?? "Cliq refused the command");
      return r;
    },
  };
}

const duck: MirrorMessage = {
  pondId: "p",
  postId: "r1",
  text: "**Pip** is done",
  sender: { kind: "duck", name: "Pip", avatarUrl: "https://img/pip.png" },
};

describe("target", () => {
  it("holds the channel's unique name and chat id", () => {
    expect(parseCliqTarget(TARGET)).toEqual({ unique: "squeakpond", chatId: "CT_1" });
    expect(() => parseCliqTarget("nochat")).toThrow();
  });
});

const restOk = (messageId = "1796693689711%2061526902127"): BridgeResult => ({ ok: true, rest: true, messageId });

describe("CliqMirrorAdapter.post", () => {
  it("still posts a quoted reply outside a thread when Cliq refuses the quote", async () => {
    const bridge = fakeBridge((_op, f) => (f.replyTo ? new BridgeError("Cliq refused the quoted post") : restOk()));
    const a = new CliqMirrorAdapter({ bridge });
    const quoted: MirrorMessage = { ...duck, replyToExternalId: "1796693689711_1" };
    expect(await a.post(TARGET, quoted)).toBe("1796693689711_61526902127");
  });

  it("sends a Duck line through the REST post with the Duck's own name and picture, and returns Cliq's id", async () => {
    const bridge = fakeBridge(() => restOk());
    const a = new CliqMirrorAdapter({ bridge, defaultImage: "https://img/default.png" });
    // The id comes back in the form handler payloads use, so a reply to the message finds it.
    expect(await a.post(TARGET, duck)).toBe("1796693689711_61526902127");
    expect(bridge.calls).toEqual([
      {
        op: "send",
        fields: {
          channel: "squeakpond",
          chat: "CT_1",
          text: "*Pip* is done",
          name: "Pip",
          image: "https://img/pip.png",
        },
      },
    ]);
  });

  it("falls back to the default picture, and sends none when there is none", async () => {
    const bridge = fakeBridge(() => restOk());
    const msg = { ...duck, sender: { kind: "duck" as const, name: "Pip" } };
    await new CliqMirrorAdapter({ bridge, defaultImage: "https://img/default.png" }).post(TARGET, msg);
    await new CliqMirrorAdapter({ bridge }).post(TARGET, msg);
    expect(bridge.calls[0]!.fields.image).toBe("https://img/default.png");
    expect(bridge.calls[1]!.fields).not.toHaveProperty("image");
  });

  it("sends a card as the bot itself: no name override", async () => {
    const bridge = fakeBridge(() => restOk());
    await new CliqMirrorAdapter({ bridge }).post(TARGET, { ...duck, sender: { kind: "room", name: "Squeak" } });
    expect(bridge.calls[0]!.op).toBe("send");
    expect(bridge.calls[0]!.fields).not.toHaveProperty("name");
  });

  it("starts a thread under the root's Cliq message while the thread's chat is unknown", async () => {
    const bridge = fakeBridge(() => restOk());
    await new CliqMirrorAdapter({ bridge }).post(TARGET, { ...duck, thread: { rootExternalId: "1_2", chatId: null } });
    expect(bridge.calls[0]!.fields).toMatchObject({ thread: "1 2" });
    expect(bridge.calls[0]!.fields).not.toHaveProperty("threadChat");
  });

  it("posts into the thread's own chat once it is known", async () => {
    const bridge = fakeBridge(() => restOk());
    await new CliqMirrorAdapter({ bridge }).post(TARGET, {
      ...duck,
      thread: { rootExternalId: "1_2", chatId: "CT_1-T-9" },
    });
    expect(bridge.calls[0]!.fields).toMatchObject({ thread: "1 2", threadChat: "CT_1-T-9" });
  });

  it("sends the old way when the pasted handler predates the REST post (it answers a bare ok)", async () => {
    const bridge = fakeBridge(() => ({ ok: true }));
    expect(await new CliqMirrorAdapter({ bridge }).post(TARGET, duck)).toBeNull();
    expect(bridge.calls.map((c) => c.op)).toEqual(["send", "line"]);
    const card = fakeBridge(() => ({ ok: true }));
    await new CliqMirrorAdapter({ bridge: card }).post(TARGET, { ...duck, sender: { kind: "room", name: "Squeak" } });
    expect(card.calls.map((c) => c.op)).toEqual(["send", "card"]);
  });

  it("gives no id when the REST post answered without one (the handler fell back to a plain post and read back)", async () => {
    const bridge = fakeBridge(() => ({
      ok: true,
      rest: true,
      recent: [{ id: "5_1", sender: "Squeak", text: "Pip is done" }],
    }));
    const a = new CliqMirrorAdapter({ bridge, sleep: async () => {} });
    expect(await a.post(TARGET, { ...duck, text: "Pip is done" })).toBeNull();
    expect(await a.resolveId(TARGET, { ...duck, text: "Pip is done" })).toBe("5_1");
    expect(bridge.calls.map((c) => c.op)).toEqual(["send"]);
  });
});

describe("pickMessageId", () => {
  const recent = [
    { id: "1000_1", sender: "Ann", text: "done" },
    { id: "1002_9", sender: "Squeak", text: "Pip is done" },
    { id: "1001_5", sender: "Squeak", text: "Pip is done" },
    { id: "1003_2", sender: "Squeak", text: "something else" },
  ];

  it("takes the newest message with the sent text, ignoring markup", () => {
    expect(pickMessageId(recent, "**Pip** is done", new Set())).toBe("1002_9");
  });

  it("skips ids an earlier post already took, so two equal lines are two messages", () => {
    expect(pickMessageId(recent, "Pip is done", new Set(["1002_9"]))).toBe("1001_5");
    expect(pickMessageId(recent, "Pip is done", new Set(["1002_9", "1001_5"]))).toBeNull();
  });

  it("finds nothing for text that is not there", () => {
    expect(pickMessageId(recent, "never sent", new Set())).toBeNull();
  });
});

describe("CliqMirrorAdapter.resolveId", () => {
  it("uses the read-back that came with the post, without asking again", async () => {
    const bridge = fakeBridge(() => ({ ok: true, recent: [{ id: "5_1", sender: "Squeak", text: "Pip is done" }] }));
    const a = new CliqMirrorAdapter({ bridge, sleep: async () => {} });
    await a.post(TARGET, { ...duck, text: "Pip is done" });
    expect(await a.resolveId(TARGET, { ...duck, text: "Pip is done" })).toBe("5_1");
    expect(bridge.calls.map((c) => c.op)).toEqual(["send", "line"]);
  });

  it("asks again when the post's read-back was too early, then gives up with null", async () => {
    let n = 0;
    const bridge = fakeBridge((op) =>
      op === "recent" && ++n === 2
        ? { ok: true, recent: [{ id: "7_1", sender: "Squeak", text: "later" }] }
        : { ok: true, recent: [] },
    );
    const a = new CliqMirrorAdapter({ bridge, sleep: async () => {} });
    await a.post(TARGET, { ...duck, text: "later" });
    expect(await a.resolveId(TARGET, { ...duck, text: "later" })).toBe("7_1");
    expect(await a.resolveId(TARGET, { ...duck, text: "never" })).toBeNull();
  });
});

describe("CliqMirrorAdapter.edit", () => {
  it("edits by chat id and message id", async () => {
    const bridge = fakeBridge(() => ({ ok: true }));
    const a = new CliqMirrorAdapter({ bridge });
    expect(await a.edit(TARGET, "5_1", { ...duck, text: "**Pip**\nnow merged" })).toBe(true);
    expect(bridge.calls[0]).toEqual({
      op: "edit",
      fields: { chat: "CT_1", messageId: "5 1", text: "*Pip*\nnow merged" },
    });
  });

  it("edits a Cliq-origin message with Cliq's id form", async () => {
    const bridge = fakeBridge(() => ({ ok: true }));
    await new CliqMirrorAdapter({ bridge }).edit(TARGET, canonicalMessageId("1796693689711%2061526902127")!, {
      ...duck,
      text: "x",
    });
    expect(bridge.calls[0]!.fields.messageId).toBe("1796693689711 61526902127");
  });

  it("edits a post inside a thread in the thread's own chat", async () => {
    const bridge = fakeBridge(() => ({ ok: true }));
    const a = new CliqMirrorAdapter({ bridge });
    await a.edit(TARGET, "5_1", { ...duck, text: "x", thread: { rootExternalId: "1_2", chatId: "CT_1-T-9" } });
    expect(bridge.calls[0]!.fields.chat).toBe("CT_1-T-9");
  });

  it("reports a refusal as false (the core posts a new line) but lets a network failure throw", async () => {
    const refused = new CliqMirrorAdapter({ bridge: fakeBridge(() => ({ ok: false })) });
    expect(await refused.edit(TARGET, "5_1", duck)).toBe(false);
    const down = new CliqMirrorAdapter({ bridge: fakeBridge(() => new BridgeError("Cliq returned 500")) });
    await expect(down.edit(TARGET, "5_1", duck)).rejects.toThrow("500");
  });
});

describe("CliqMirrorAdapter.findPosted", () => {
  const sent: MirrorMessage = { ...duck, text: "On it: write a file" };

  it("finds the message a timed-out post left in the channel, from the same sender, and claims it once", async () => {
    const bridge = fakeBridge(() => ({
      ok: true,
      recent: [
        { id: "9_1", sender: "Ann", text: "On it: write a file" },
        { id: "8_1", sender: "Pip", text: "On it: write a file" },
      ],
    }));
    const a = new CliqMirrorAdapter({ bridge });
    expect(await a.findPosted(TARGET, sent)).toBe("8_1");
    // The same message is never adopted for a second post.
    expect(await a.findPosted(TARGET, sent)).toBeNull();
    expect(bridge.calls[0]).toEqual({ op: "recent", fields: { chat: "CT_1" } });
  });

  it("is null when the text is not there or the read fails", async () => {
    const none = new CliqMirrorAdapter({
      bridge: fakeBridge(() => ({ ok: true, recent: [{ id: "1_1", sender: "Pip", text: "other" }] })),
    });
    expect(await none.findPosted(TARGET, sent)).toBeNull();
    // A read that fails knows nothing: it throws instead of saying "not there".
    const down = new CliqMirrorAdapter({ bridge: fakeBridge(() => new Error("offline")) });
    await expect(down.findPosted(TARGET, sent)).rejects.toThrow("offline");
  });
});

describe("CliqMirrorAdapter direct bot post", () => {
  const WEBHOOK = "https://cliq.zoho.in/api/v2/bots/squeak/message?zapikey=SECRETTOKEN123";
  const reply = (status: number, body: unknown) => async () =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  function make(fetchImpl: typeof fetch, bridge = fakeBridge(() => restOk("9_9"))) {
    const a = new CliqMirrorAdapter({ bridge, direct: { webhookUrl: WEBHOOK, botName: "squeak", fetch: fetchImpl } });
    return { a, bridge };
  }

  it("posts to the channel endpoint as the Duck and takes the synchronous id; the relay is not used", async () => {
    const seen: { url: string; body: Record<string, unknown> }[] = [];
    const f = (async (url: URL, init: RequestInit) => {
      seen.push({ url: String(url), body: JSON.parse(String(init.body)) });
      return new Response('{"message_id":"1796693689711%2061526902127"}', { status: 200 });
    }) as unknown as typeof fetch;
    const { a, bridge } = make(f);
    expect(await a.post(TARGET, duck)).toBe("1796693689711_61526902127");
    expect(bridge.calls).toHaveLength(0);
    expect(seen[0]!.url).toContain("/api/v2/channelsbyname/squeakpond/message?bot_unique_name=squeak&zapikey=");
    expect(seen[0]!.body).toMatchObject({
      sync_message: true,
      bot: { name: "Pip", image: "https://img/pip.png" },
    });
  });

  it("a card's buttons go out as Cliq's invoke.function buttons, only with a button function, and the card is the bot's own", async () => {
    const bodies: Record<string, unknown>[] = [];
    const f = (async (_url: URL, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response('{"message_id":"1_2"}', { status: 200 });
    }) as unknown as typeof fetch;
    const card: MirrorMessage = {
      pondId: "p",
      postId: "suggest:t1:v1",
      text: "**Fix**",
      sender: { kind: "room", name: "Squeak" },
      buttons: [{ label: "Go", key: "rc:s:g:t1:1" }],
    };
    const bridge = fakeBridge(() => restOk("9_9"));
    const withFn = new CliqMirrorAdapter({
      bridge,
      direct: {
        webhookUrl: WEBHOOK,
        botName: "squeak",
        fetch: f,
        buttonFunction: { name: "squeakbutton", owner: "o@x.in" },
      },
    });
    await withFn.post(TARGET, card);
    expect(bodies[0]!.bot).toBeUndefined();
    expect(bodies[0]!.buttons).toEqual([
      {
        label: "Go",
        type: "+",
        key: "rc:s:g:t1:1",
        arguments: { key: "rc:s:g:t1:1" },
        action: { type: "invoke.function", data: { name: "squeakbutton", owner: "o@x.in" } },
      },
    ]);
    await make(f).a.post(TARGET, card);
    expect(bodies[1]!.buttons).toBeUndefined();
  });

  it("a thread reply carries thread_message_id; with a thread chat it posts to that chat", async () => {
    const urls: string[] = [];
    const bodies: Record<string, unknown>[] = [];
    const f = (async (url: URL, init: RequestInit) => {
      urls.push(url.pathname);
      bodies.push(JSON.parse(String(init.body)));
      return new Response('{"message_id":"1_2"}', { status: 200 });
    }) as unknown as typeof fetch;
    const { a } = make(f);
    await a.post(TARGET, { ...duck, thread: { rootExternalId: "5_5", chatId: null } });
    await a.post(TARGET, { ...duck, text: "two", thread: { rootExternalId: "5_5", chatId: "CT_T" } });
    expect(urls).toEqual(["/api/v2/channelsbyname/squeakpond/message", "/api/v2/chats/CT_T/message"]);
    expect(bodies[0]!.thread_message_id).toBe("5 5");
    expect(bodies[1]!.thread_message_id).toBeUndefined();
  });

  it("a thread reply under a Cliq-origin root sends Cliq's id form on the direct path and the bridge path", async () => {
    const root = canonicalMessageId("1796693689711%2061526902127")!;
    const bodies: Record<string, unknown>[] = [];
    const f = (async (_url: URL, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response('{"message_id":"1_2"}', { status: 200 });
    }) as unknown as typeof fetch;
    await make(f).a.post(TARGET, { ...duck, thread: { rootExternalId: root, chatId: null } });
    expect(bodies[0]!.thread_message_id).toBe("1796693689711 61526902127");
    const bridge = fakeBridge(() => restOk());
    await new CliqMirrorAdapter({ bridge }).post(TARGET, {
      ...duck,
      thread: { rootExternalId: root, chatId: "CT_1-T-9" },
    });
    expect(bridge.calls[0]!.fields).toMatchObject({ thread: "1796693689711 61526902127", threadChat: "CT_1-T-9" });
  });

  it("falls back to the relay on a network error, a 5xx and an auth refusal (nothing on the channel to adopt)", async () => {
    for (const f of [
      (async () => {
        throw new Error("down");
      }) as unknown as typeof fetch,
      reply(502, "bad gateway") as unknown as typeof fetch,
      reply(403, "no") as unknown as typeof fetch,
    ]) {
      const { a, bridge } = make(
        f,
        fakeBridge((op) => (op === "recent" ? { ok: true, recent: [] } : restOk("7_7"))),
      );
      expect(await a.post(TARGET, duck)).toBe("7_7");
      expect(bridge.calls.some((c) => c.op === "send")).toBe(true);
    }
  });

  it("adopts a message that landed before a 5xx instead of posting it again", async () => {
    const bridge = fakeBridge(() => ({ ok: true, recent: [{ id: "4_4", sender: "Pip", text: "*Pip* is done" }] }));
    const { a } = make(reply(504, "") as unknown as typeof fetch, bridge);
    expect(await a.post(TARGET, duck)).toBe("4_4");
    expect(bridge.calls.map((c) => c.op)).toEqual(["recent"]);
  });

  it("a Cliq refusal (bot not a member) is an error with the code only, never the URL", async () => {
    const { a } = make(reply(400, { code: "bot_not_member" }) as unknown as typeof fetch);
    const error = await a.post(TARGET, duck).catch((e: Error) => e);
    expect((error as Error).message).toBe("Cliq refused the post (400 bot_not_member)");
    expect((error as Error).message).not.toContain("SECRETTOKEN123");
  });

  it("refuses for good (PermanentRefusal) on a 4xx that a retry cannot fix, and on Cliq's own refusal codes", async () => {
    for (const [status, body] of [
      [400, { code: "bot_not_member" }],
      [404, { code: "channel_not_exists" }],
      [400, { code: "extra_param_found" }],
      [400, ""],
      [422, "nope"],
    ] as const) {
      const { a } = make(reply(status, body) as unknown as typeof fetch);
      const error = await a.post(TARGET, duck).catch((e: Error) => e);
      expect(error).toBeInstanceOf(PermanentRefusal);
    }
  });

  it("keeps a 429, a 408, a 5xx and a network failure retryable (never a PermanentRefusal)", async () => {
    for (const f of [
      reply(429, "slow down"),
      reply(408, ""),
      (async () => {
        throw new Error("down");
      }) as unknown as typeof fetch,
    ] as unknown as Array<typeof fetch>) {
      const { a } = make(
        f,
        fakeBridge(() => new BridgeError("Cliq returned 500")),
      );
      const error = await a.post(TARGET, duck).catch((e: Error) => e);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(PermanentRefusal);
    }
  });

  it("a refusal the relay handler reports for a post is permanent; a transport failure is not", async () => {
    const refused = new CliqMirrorAdapter({
      bridge: fakeBridge(() => ({ ok: false, error: "Cliq refused the thread post" })),
    });
    expect(await refused.post(TARGET, duck).catch((e: Error) => e)).toBeInstanceOf(PermanentRefusal);
    const down = new CliqMirrorAdapter({ bridge: fakeBridge(() => new BridgeError("Cliq returned 500")) });
    const error = await down.post(TARGET, duck).catch((e: Error) => e);
    expect(error).not.toBeInstanceOf(PermanentRefusal);
  });
});

describe("CliqMirrorAdapter relay answer lost", () => {
  it("a relay command the webhook took but nobody answered is PostAnswerLost, not a failure to retry", async () => {
    const bridge = fakeBridge(() => new BridgeError("Cliq did not answer in time", { answerLost: true }));
    await expect(new CliqMirrorAdapter({ bridge }).post(TARGET, duck)).rejects.toBeInstanceOf(PostAnswerLost);
    expect(bridge.calls).toHaveLength(1);
  });

  it("an Owner post whose answer is lost is not re-sent as the bot under their name", async () => {
    const bridge = fakeBridge(() => new BridgeError("Cliq did not answer in time", { answerLost: true }));
    const self = { ...duck, sender: { kind: "person" as const, name: "Sibhi", self: true as const } };
    await expect(new CliqMirrorAdapter({ bridge }).post(TARGET, self)).rejects.toBeInstanceOf(PostAnswerLost);
    expect(bridge.calls).toHaveLength(1);
  });

  it("an Owner thread post carries asUser with their name and image, for the bot fallback", async () => {
    const bridge = fakeBridge(() => ({ ok: true, rest: true, messageId: "1_2" }) as never);
    const self = {
      ...duck,
      sender: { kind: "person" as const, name: "Sibhi", avatarUrl: "https://img/s.png", self: true as const },
      thread: { rootExternalId: "1_1", chatId: "CT_t" },
    };
    await new CliqMirrorAdapter({ bridge }).post(TARGET, self as never);
    expect(bridge.calls[0]).toMatchObject({
      op: "send",
      fields: { asUser: "1", name: "Sibhi", image: "https://img/s.png", thread: "1 1", threadChat: "CT_t" },
    });
  });

  it("a plain failure still throws as itself", async () => {
    const bridge = fakeBridge(() => new BridgeError("Cliq returned 500"));
    await expect(new CliqMirrorAdapter({ bridge }).post(TARGET, duck)).rejects.toThrow("Cliq returned 500");
  });
});

describe("CliqMirrorAdapter.delete", () => {
  it("sends the delete op with Cliq's id form in the chat, or the thread's own chat", async () => {
    const bridge = fakeBridge(() => ({ ok: true }));
    const a = new CliqMirrorAdapter({ bridge });
    expect(await a.delete(TARGET, "1796693689711_61526902127")).toBe(true);
    expect(await a.delete(TARGET, "5_1", { rootExternalId: "1_2", chatId: "CT_1-T-9" })).toBe(true);
    expect(bridge.calls).toEqual([
      { op: "delete", fields: { chat: "CT_1", messageId: "1796693689711 61526902127" } },
      { op: "delete", fields: { chat: "CT_1-T-9", messageId: "5 1" } },
    ]);
  });

  it("reports a refusal as false and lets a network failure throw", async () => {
    expect(await new CliqMirrorAdapter({ bridge: fakeBridge(() => ({ ok: false })) }).delete(TARGET, "5_1")).toBe(
      false,
    );
    const down = new CliqMirrorAdapter({ bridge: fakeBridge(() => new BridgeError("Cliq returned 500")) });
    await expect(down.delete(TARGET, "5_1")).rejects.toThrow("500");
  });
});

it("carries working buttons through a bridge card fallback and clears them on edit", async () => {
  const channel = new Map<string, { text: string; buttons: Array<{ label: string; arguments: { key: string } }> }>();
  const bridge = fakeBridge((op, fields) => {
    if (op === "card" || op === "edit") {
      channel.set("9_1", { text: fields.text!, buttons: JSON.parse(fields.buttons ?? "[]") });
      return { ok: true, recent: [{ id: "9_1", text: fields.text!, sender: "Squeak" }] };
    }
    return { ok: true };
  });
  const a = new CliqMirrorAdapter({ bridge, buttonFunction: { name: "squeakbutton", owner: "owner@example.test" } });
  const card: MirrorMessage = {
    ...duck,
    text: "Which branch?",
    sender: { kind: "room", name: "Squeak" },
    buttons: [{ label: "Reply", key: "rc:q:r:task%3A42:rq1" }],
  };
  await a.post(TARGET, card);
  const id = await a.resolveId(TARGET, card);
  expect(id).toBe("9_1");
  expect(channel.get(id!)?.buttons).toEqual([
    expect.objectContaining({ label: "Reply", arguments: { key: "rc:q:r:task%3A42:rq1" } }),
  ]);
  await a.edit(TARGET, id!, { ...card, text: "Answered", buttons: [] });
  expect(channel.get(id!)).toEqual({ text: "Answered", buttons: [] });
});

describe("long messages", () => {
  it("a 9000-character message goes out as 3 ordered posts in the same thread, never clipped", async () => {
    const paragraphs = Array.from({ length: 9 }, (_, i) => `${String(i)}`.repeat(990) + ".");
    const text = paragraphs.join("\n\n");
    const bridge = fakeBridge(() => restOk("9_9"));
    const a = new CliqMirrorAdapter({ bridge });
    const thread = { rootExternalId: "1_2", chatId: "CT_1-T-9" };
    const id = await a.post(TARGET, { ...duck, text, thread, sender: { kind: "person", name: "Ann · via Squeak" } });
    expect(id).toBe("9_9");
    expect(bridge.calls).toHaveLength(3);
    const sent = bridge.calls.map((c) => c.fields.text!);
    for (const part of sent) expect(part.length).toBeLessThanOrEqual(4000);
    expect(sent.join("\n\n")).toBe(text);
    for (const c of bridge.calls) {
      expect(c.fields.thread).toBe("1 2");
      expect(c.fields.threadChat).toBe("CT_1-T-9");
      expect(c.fields.name).toBe("Ann · via Squeak");
    }
  });

  it("a short message stays one post", async () => {
    const bridge = fakeBridge(() => restOk("9_9"));
    await new CliqMirrorAdapter({ bridge }).post(TARGET, duck);
    expect(bridge.calls).toHaveLength(1);
  });

  it("splitForCliq breaks an endless line at the limit", () => {
    expect(splitForCliq("x".repeat(9000)).map((p) => p.length)).toEqual([4000, 4000, 1000]);
  });
});

describe("PeopleBook", () => {
  function db() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cliq-people-"));
    const fleet = new FleetStore(path.join(dir, "bridge.db"));
    fleet.init();
    return { store: new CliqStore(fleet.sharedDb()), done: () => fs.rmSync(dir, { recursive: true, force: true }) };
  }

  it("preserves the display name across restart and resolves a lowercase mention", () => {
    const { store, done } = db();
    const storage = { load: () => store.listCliqPeople(), save: (n: string, i: string) => store.setCliqPerson(n, i) };
    new PeopleBook({ storage }).remember("Asha Rao", "zuid-1");
    const fresh = new PeopleBook({ storage });
    expect(fresh.nameOf("zuid-1")).toBe("Asha Rao");
    expect(applyMentions("ping @asha rao now", fresh)).toBe("ping {@zuid-1} now");
    done();
  });

  it("is seeded from the Squeak directory without anyone speaking, and the directory wins", () => {
    const book = new PeopleBook({ seed: () => [{ name: "Sibhi", id: "zuid-9" }] });
    expect(applyMentions("hi @Sibhi", book)).toBe("hi {@zuid-9}");
    book.remember("Sibhi", "other");
    expect(book.names().find((n) => n.name === "Sibhi")?.id).toBe("zuid-9");
  });
});

describe("a Member's post in Cliq", () => {
  it("carries the Squeak name (via Squeak) and the Squeak picture, not Cliq's", async () => {
    const bodies: Record<string, unknown>[] = [];
    const f = (async (_u: URL, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response('{"message_id":"1_2"}', { status: 200 });
    }) as unknown as typeof fetch;
    const a = new CliqMirrorAdapter({
      bridge: fakeBridge(() => restOk()),
      direct: { webhookUrl: "https://cliq.zoho.in/api/v2/bots/squeak/message?zapikey=T", botName: "squeak", fetch: f },
    });
    await a.post(TARGET, {
      ...duck,
      sender: { kind: "person", name: "Ann Lee · via Squeak", avatarUrl: "https://img/ann.png" },
    });
    expect(bodies[0]!.bot).toEqual({ name: "Ann Lee · via Squeak", image: "https://img/ann.png" });
  });
});
