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

describe("CliqMirrorAdapter.post", () => {
  it("sends a Duck line with the Duck's own name and picture", async () => {
    const bridge = fakeBridge(() => ({ ok: true }));
    const a = new CliqMirrorAdapter({ bridge, defaultImage: "https://img/default.png" });
    expect(await a.post(TARGET, duck)).toBeNull();
    expect(bridge.calls[0]).toEqual({
      op: "line",
      fields: { channel: "squeakpond", chat: "CT_1", text: "*Pip* is done", name: "Pip", image: "https://img/pip.png" },
    });
  });

  it("falls back to the default picture, and sends none when there is none", async () => {
    const bridge = fakeBridge(() => ({ ok: true }));
    const msg = { ...duck, sender: { kind: "duck" as const, name: "Pip" } };
    await new CliqMirrorAdapter({ bridge, defaultImage: "https://img/default.png" }).post(TARGET, msg);
    await new CliqMirrorAdapter({ bridge }).post(TARGET, msg);
    expect(bridge.calls[0]!.fields.image).toBe("https://img/default.png");
    expect(bridge.calls[1]!.fields).not.toHaveProperty("image");
  });

  it("sends a card as the bot itself: the card op, no name override", async () => {
    const bridge = fakeBridge(() => ({ ok: true }));
    await new CliqMirrorAdapter({ bridge }).post(TARGET, {
      ...duck,
      sender: { kind: "room", name: "Squeak" },
    });
    expect(bridge.calls[0]!.op).toBe("card");
    expect(bridge.calls[0]!.fields).not.toHaveProperty("name");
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
    expect(bridge.calls.map((c) => c.op)).toEqual(["line"]);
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

  it("reports a refusal as false (the core posts a new line) but lets a network failure throw", async () => {
    const refused = new CliqMirrorAdapter({ bridge: fakeBridge(() => ({ ok: false })) });
    expect(await refused.edit(TARGET, "5_1", duck)).toBe(false);
    const down = new CliqMirrorAdapter({ bridge: fakeBridge(() => new BridgeError("Cliq returned 500")) });
    await expect(down.edit(TARGET, "5_1", duck)).rejects.toThrow("500");
  });
});
