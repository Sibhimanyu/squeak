import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { FleetStore } from "../fleet/fleet-store.js";
import { BridgeError, type BatchOp, type BridgeOp, type BridgeResult } from "./cliq-bridge.js";
import { CliqStore } from "./cliq-store.js";
import { canonicalMessageId } from "./inbox.js";
import {
  CliqMirrorAdapter,
  PeopleBook,
  applyMentions,
  cliqTarget,
  parseCliqTarget,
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
    /** One entry per batch call: the ops it carried. Each op is answered as a single `send` would be. */
    batches: [] as BatchOp[][],
    batch: async function (this: { batches: BatchOp[][] }, ops: BatchOp[]) {
      this.batches.push(ops);
      const items: Array<{ ok: boolean; error?: string; messageId?: string }> = [];
      for (const o of ops) {
        const r = answer(o.op, o.fields);
        if (r instanceof Error) throw r;
        items.push(
          r.ok
            ? { ok: true, ...(r.messageId ? { messageId: r.messageId } : {}) }
            : { ok: false, error: r.error ?? "refused" },
        );
        if (!r.ok) break;
      }
      return { items };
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

  it("gives no id when Cliq answered without one: the delivery check finds the message later", async () => {
    const bridge = fakeBridge(() => ({ ok: true, rest: true }));
    expect(await new CliqMirrorAdapter({ bridge }).post(TARGET, duck)).toBeNull();
    expect(bridge.calls.map((c) => c.op)).toEqual(["send"]);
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

  it("falls back to the relay on an auth refusal", async () => {
    const { a, bridge } = make(
      reply(403, "no") as unknown as typeof fetch,
      fakeBridge(() => restOk("7_7")),
    );
    expect(await a.post(TARGET, duck)).toBe("7_7");
    expect(bridge.calls.some((c) => c.op === "send")).toBe(true);
  });

  it("a direct post whose answer is lost (a network failure, a 5xx, no id) is never sent again nor guessed at", async () => {
    for (const f of [
      (async () => {
        throw new Error("down");
      }) as unknown as typeof fetch,
      reply(504, "") as unknown as typeof fetch,
      reply(200, "{}") as unknown as typeof fetch,
    ]) {
      const { a, bridge } = make(f);
      await expect(a.post(TARGET, duck)).rejects.toBeInstanceOf(PostAnswerLost);
      expect(bridge.calls).toHaveLength(0);
    }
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

  it("keeps a 429 and a 408 retryable (never a PermanentRefusal)", async () => {
    for (const f of [reply(429, "slow down"), reply(408, "")] as unknown as Array<typeof fetch>) {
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

it("carries working buttons through a bridge post and clears them on edit", async () => {
  const channel = new Map<string, { text: string; buttons: Array<{ label: string; arguments: { key: string } }> }>();
  const bridge = fakeBridge((op, fields) => {
    if (op === "send" || op === "edit") {
      channel.set("9_1", { text: fields.text!, buttons: JSON.parse(fields.buttons ?? "[]") });
      return { ok: true, rest: true, messageId: "9 1" };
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
  const id = await a.post(TARGET, card);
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

describe("CliqMirrorAdapter batch", () => {
  const post = (n: number): MirrorMessage => ({ ...duck, postId: `r${n}`, text: `line ${n}` });

  it("sends several posts as one bridge call, in order, one id back for each", async () => {
    let n = 0;
    const bridge = fakeBridge(() => restOk(`${100 + ++n}_1`));
    const a = new CliqMirrorAdapter({ bridge });
    const out = await a.batch.send(TARGET, [post(1), post(2), post(3)]);
    expect(bridge.batches).toHaveLength(1);
    expect(bridge.batches[0]!.map((o) => o.fields.text)).toEqual(["line 1", "line 2", "line 3"]);
    expect(bridge.calls).toHaveLength(0);
    expect(out).toEqual([{ id: "101_1" }, { id: "102_1" }, { id: "103_1" }]);
  });

  it("stops at the first refusal: the ones before it have ids, it says why, the rest are not tried", async () => {
    let n = 0;
    const bridge = fakeBridge((_op, f) =>
      f.text === "line 3" ? { ok: false, error: "Cliq refused the post" } : restOk(`${200 + ++n}_1`),
    );
    const out = await new CliqMirrorAdapter({ bridge }).batch.send(TARGET, [post(1), post(2), post(3), post(4)]);
    expect(out).toEqual([{ id: "201_1" }, { id: "202_1" }, { refused: "Cliq refused the post" }]);
  });

  it("a batch whose answer is lost is PostAnswerLost for the whole batch", async () => {
    const bridge = fakeBridge(() => new BridgeError("Cliq did not answer in time", { answerLost: true }));
    await expect(new CliqMirrorAdapter({ bridge }).batch.send(TARGET, [post(1), post(2)])).rejects.toBeInstanceOf(
      PostAnswerLost,
    );
  });

  it("keeps a batch under the size bound: the posts that do not fit are left for the next one", async () => {
    const bridge = fakeBridge(() => restOk("1_1"));
    const big = (n: number): MirrorMessage => ({ ...duck, postId: `b${n}`, text: "x".repeat(3900) });
    const out = await new CliqMirrorAdapter({ bridge }).batch.send(TARGET, [
      big(1),
      big(2),
      big(3),
      big(4),
      big(5),
      big(6),
      big(7),
    ]);
    expect(out.length).toBeLessThan(7);
    expect(out.length).toBeGreaterThan(0);
  });

  it("does not batch a post as the Owner: it has its own fallback", () => {
    const a = new CliqMirrorAdapter({ bridge: fakeBridge(() => restOk()) });
    expect(a.batch.accepts({ ...duck, sender: { kind: "person", name: "Sibhi", self: true } })).toBe(false);
    expect(a.batch.accepts(duck)).toBe(true);
  });

  it("waits while the Incoming Webhook handler is not the current one", () => {
    let current = false;
    const a = new CliqMirrorAdapter({
      bridge: fakeBridge(() => restOk()),
      contract: { isCurrent: () => current, refresh: () => undefined },
    });
    expect(a.ready()).toBe(false);
    current = true;
    expect(a.ready()).toBe(true);
  });
});
