import { describe, expect, it } from "vitest";

import { BridgeError, type BridgeOp, type BridgeResult } from "./cliq-bridge.js";
import { applyMentions, CliqMirrorAdapter, cliqTarget, EchoGuard, PeopleBook } from "./cliq-mirror-adapter.js";
import { cliqMirrorHandlerBlocks } from "./setup.js";
import type { MirrorMessage } from "../mirror/mirror-types.js";

const TARGET = cliqTarget("squeakpond", "CT_1");
const REST: BridgeResult = { ok: true, rest: true, messageId: "1796693689711%2061526902127" };

function fakeBridge(answer: (op: BridgeOp, f: Record<string, string>) => BridgeResult | Error) {
  const calls: Array<{ op: BridgeOp; fields: Record<string, string> }> = [];
  return {
    calls,
    run: async (op: BridgeOp, fields: Record<string, string> = {}) => {
      calls.push({ op, fields });
      const r = answer(op, fields);
      if (r instanceof Error) throw r;
      return r;
    },
  };
}

const owner: MirrorMessage = {
  pondId: "p",
  postId: "r1",
  text: "ship it @Asha",
  sender: { kind: "person", name: "Sib", self: true },
};

describe("the Owner's posts go out as their real Cliq identity", () => {
  it("sends as them (the handler puts no bot on this path), and expects the echo before the post goes out", async () => {
    const echoes = new EchoGuard();
    const seen: boolean[] = [];
    const bridge = fakeBridge(() => {
      // The echo can beat the returned id: it is already expected while the post is in flight.
      seen.push(echoes.consume("ship it @Asha"));
      return REST;
    });
    const id = await new CliqMirrorAdapter({ bridge, echoes, defaultImage: "https://img/d.png" }).post(TARGET, owner);
    expect(id).toBe("1796693689711_61526902127");
    expect(bridge.calls[0]!.fields).toMatchObject({ asUser: "1", text: "ship it @Asha" });
    // The name and picture ride along only for the handler's thread fallback; its as-you path ignores them.
    expect(bridge.calls[0]!.fields).toMatchObject({ name: "Sib", image: "https://img/d.png" });
    expect(seen).toEqual([true]);
  });

  it("falls back to the bot under their name when the connection cannot post as them, and gives the echo back", async () => {
    const echoes = new EchoGuard();
    const bridge = fakeBridge((_op, f) => (f.asUser ? new BridgeError("Cliq refused the post as you") : REST));
    await new CliqMirrorAdapter({ bridge, echoes }).post(TARGET, owner);
    expect(bridge.calls.map((c) => c.fields.asUser)).toEqual(["1", undefined]);
    expect(bridge.calls[1]!.fields.name).toBe("Sib");
    expect(echoes.consume("ship it @Asha")).toBe(false);
  });

  it("a Duck or another person is never sent as the connection", async () => {
    const bridge = fakeBridge(() => REST);
    const a = new CliqMirrorAdapter({ bridge });
    await a.post(TARGET, {
      ...owner,
      sender: { kind: "person", name: "Asha · via Squeak", avatarUrl: "https://img/a.png" },
    });
    await a.post(TARGET, { ...owner, sender: { kind: "duck", name: "Pip" } });
    expect(bridge.calls.every((c) => !("asUser" in c.fields))).toBe(true);
    expect(bridge.calls[0]!.fields).toMatchObject({ name: "Asha · via Squeak", image: "https://img/a.png" });
  });
});

describe("EchoGuard", () => {
  it("spends each expectation once, ignores markup, and lets it expire", () => {
    let t = 0;
    const g = new EchoGuard(() => t, 1000);
    g.expect("**done** now");
    g.expect("**done** now");
    expect(g.consume("*done* now")).toBe(true);
    expect(g.consume("done now")).toBe(true);
    expect(g.consume("done now")).toBe(false);
    g.expect("late");
    t += 1001;
    expect(g.consume("late")).toBe(false);
    expect(g.consume("something else")).toBe(false);
  });
});

describe("mentions", () => {
  it("turns @Name of a person heard in the channel into Cliq's mention markup, longest name first", () => {
    const book = new PeopleBook();
    book.remember("Ann", "1");
    book.remember("Ann Lee", "2");
    expect(applyMentions("hi @Ann Lee and @ann, not @Annabel or @Zed", book)).toBe(
      "hi {@2} and {@1}, not @Annabel or @Zed",
    );
  });

  it("goes out in the post's text, and an unknown name stays plain", async () => {
    const people = new PeopleBook();
    people.remember("Asha", "777");
    const bridge = fakeBridge(() => REST);
    await new CliqMirrorAdapter({ bridge, people }).post(TARGET, { ...owner, text: "ping @Asha and @Bob" });
    expect(bridge.calls[0]!.fields.text).toBe("ping {@777} and @Bob");
  });
});

describe("handler", () => {
  const relay = { projectId: "p", relayId: "r".repeat(43), secret: "k".repeat(64), databaseUrl: null, catalyst: null };
  const catalyst = { ...relay, catalyst: { relayUrl: "https://relay.example/server", cliqKey: "CK" } };
  it("posts as the user with no bot name or bot map, and never falls back silently", () => {
    const { incoming } = cliqMirrorHandlerBlocks(catalyst, {
      bot: "squeakbot",
      connection: "squeakmirror",
      cliqHost: "cliq.zoho.in",
    });
    expect(incoming).toContain('if(cmd.get("asUser") != null)');
    expect(incoming).toContain(
      'sendurl = "https://cliq.zoho.in/api/v2/channelsbyname/" + cmd.get("channel") + "/message";',
    );
    expect(incoming).toContain('sendurl = "https://cliq.zoho.in/api/v2/chats/" + cmd.get("threadChat") + "/message";');
    expect(incoming).toContain('cmd.get("name") != null && cmd.get("asUser") == null');
    expect(incoming).toContain("Cliq refused the post as you");
  });
});
