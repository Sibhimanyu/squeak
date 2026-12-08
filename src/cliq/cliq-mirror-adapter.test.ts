import { describe, expect, it } from "vitest";

import { BridgeError, type BridgeOp, type BridgeResult } from "./cliq-bridge.js";
import { CliqMirrorAdapter, cliqTarget, parseCliqTarget, pickMessageId } from "./cliq-mirror-adapter.js";
import type { MirrorMessage } from "../mirror/mirror-types.js";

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
    expect(bridge.calls[0]!.fields).toMatchObject({ thread: "1_2" });
    expect(bridge.calls[0]!.fields).not.toHaveProperty("threadChat");
  });

  it("posts into the thread's own chat once it is known", async () => {
    const bridge = fakeBridge(() => restOk());
    await new CliqMirrorAdapter({ bridge }).post(TARGET, {
      ...duck,
      thread: { rootExternalId: "1_2", chatId: "CT_1-T-9" },
    });
    expect(bridge.calls[0]!.fields).toMatchObject({ thread: "1_2", threadChat: "CT_1-T-9" });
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
      fields: { chat: "CT_1", messageId: "5_1", text: "*Pip*\nnow merged" },
    });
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
    const down = new CliqMirrorAdapter({ bridge: fakeBridge(() => new Error("offline")) });
    expect(await down.findPosted(TARGET, sent)).toBeNull();
  });
});
