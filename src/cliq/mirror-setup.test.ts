import { expectedVersions } from "./handler-contract.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { NativeStore } from "../native/store.js";
import { logger } from "../utils/logger.js";
import { signCliqBox } from "./inbox.js";
import { mirrorHooks } from "./cliq-host.js";
import { CliqMirrorSetup } from "./mirror-setup.js";
import { cliqMirrorHandlerBlocks, type RelaySettings } from "./setup.js";

const WEBHOOK = "https://cliq.zoho.in/api/v2/bots/squeakbot/message?zapikey=KEY123";
const SECRET = "s".repeat(64);
const RELAY: RelaySettings = {
  projectId: "p",
  relayId: "relay1",
  secret: SECRET,
  databaseUrl: "https://example.firebaseio.com",
  catalyst: null,
};
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "mirror-setup-"));
  dirs.push(d);
  return d;
}

function harness(opts: { env?: boolean; running?: boolean; ponds?: string[]; now?: { t: number } } = {}) {
  const dir = tmp();
  const envPath = path.join(dir, ".env");
  fs.writeFileSync(
    envPath,
    opts.env === false
      ? ""
      : `SQUEAK_CLIQ_WEBHOOK_URL=${WEBHOOK}\nSQUEAK_CLIQ_RELAY_SECRET=${SECRET}\nSQUEAK_CLIQ_OWNER_ID=9001\n`,
  );
  const store = new NativeStore(path.join(dir, "native.db"));
  const ids: Record<string, string> = {};
  for (const name of opts.ponds ?? ["alpha", "beta"]) {
    ids[name] = store.createProject({ name, rootPath: tmp(), defaultBranch: "main", kind: "folder" }).id;
  }
  store.close();
  const calls: Array<{ box: string; sig: string }> = [];
  let answer: () => Response = () => new Response(JSON.stringify({ ok: true, connection: true }));
  const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
    calls.push(JSON.parse(init!.body as string));
    return answer();
  });
  const now = opts.now ?? { t: Date.UTC(2026, 11, 7, 12) };
  const counted = { reloads: 0 };
  const setup = new CliqMirrorSetup({
    envPath,
    supportDir: dir,
    handlers: { relaySettings: () => (opts.env === false ? null : RELAY), ensure: async () => undefined },
    hostMirrorRunning: async () => opts.running !== false,
    fetch: fetchImpl as unknown as typeof fetch,
    now: () => now.t,
    reloadHost: () => {
      counted.reloads += 1;
    },
  });
  return {
    get reloads() {
      return counted.reloads;
    },
    dir,
    envPath,
    ids,
    setup,
    calls,
    fetchImpl,
    now,
    reply: (f: () => Response) => {
      answer = f;
    },
  };
}

const CURRENT = expectedVersions().incoming;
const done = (v: { steps: Array<{ id: string; done: boolean }> }) =>
  Object.fromEntries(v.steps.map((s) => [s.id, s.done]));

describe("the Room in Cliq view", () => {
  it("starts with only the webhook step done and lists every Pond to link, newest activity first", async () => {
    const h = harness();
    const v = await h.setup.view();
    expect(done(v)).toEqual({ webhook: true, participation: false, connection: false, handlers: false, pond: false });
    expect(v.steps.map((s) => s.id)).toEqual(["webhook", "participation", "connection", "handlers", "pond"]);
    expect(v.ponds.map((p) => p.pondName).sort()).toEqual(["alpha", "beta"]);
    expect(v.ponds.every((p) => p.pondId.length > 0)).toBe(true);
    expect(v.bindings).toEqual([]);
    expect(v.connection).toEqual({
      name: "squeakmirror",
      scopes: [
        "Channels.CREATE",
        "Channels.READ",
        "Channels.UPDATE",
        "Chats.READ",
        "Messages.READ",
        "Messages.UPDATE",
        "Messages.DELETE",
        "Webhooks.CREATE",
      ],
    });
    expect(v.mirrorRunning).toBe(true);
    expect(v.note).toBeUndefined();
  });

  it("gives the two handlers with this Mac's secret, each with where to paste it", async () => {
    const h = harness();
    const v = await h.setup.view();
    const copies = v.steps.find((s) => s.id === "handlers")!.copies;
    expect(copies.map((c) => c.where)).toEqual([
      "Bots › Squeak › Edit Handlers › Incoming Webhook Handler",
      "Bots › Squeak › Edit Handlers › Participation Handler",
    ]);
    const expected = cliqMirrorHandlerBlocks(RELAY, {
      bot: "squeakbot",
      connection: "squeakmirror",
      cliqHost: "cliq.zoho.in",
    });
    expect(copies[0]!.value).toBe(expected.incoming);
    expect(copies[1]!.value).toBe(expected.participation);
    expect(copies[0]!.value).toContain('op == "ping"');
    expect(copies[1]!.value).toContain('"joined"');
  });

  it("has no handler code, and an open first step, until the cards setup is finished", async () => {
    const h = harness({ env: false });
    const v = await h.setup.view();
    expect(done(v).webhook).toBe(false);
    expect(v.steps.find((s) => s.id === "handlers")!.copies).toEqual([]);
  });

  it("says the session host must restart when its mirror is not running", async () => {
    const h = harness({ running: false });
    const v = await h.setup.view();
    expect(v.mirrorRunning).toBe(false);
    expect(v.note).toContain("Restart Squeak");
  });
});

describe("Check", () => {
  it("signs a ping, ticks the connection and handler steps on success, and remembers the result", async () => {
    const h = harness();
    const last = await h.setup.check();
    expect(last).toMatchObject({
      ok: true,
      connection: true,
      message: "The handler answered and the connection works.",
    });
    const sent = h.calls[0]!;
    expect(sent.sig).toBe(signCliqBox(SECRET, sent.box));
    expect(JSON.parse(sent.box)).toMatchObject({ op: "ping" });
    const v = await h.setup.view();
    expect(done(v)).toMatchObject({ connection: true, handlers: true });
    expect(v.lastCheck).toMatchObject({ ok: true });
  });

  it("reports a working handler with a broken connection in plain words: handlers tick, connection does not", async () => {
    const h = harness();
    h.reply(() => new Response(JSON.stringify({ ok: true, connection: false })));
    const last = await h.setup.check();
    expect(last.ok).toBe(true);
    expect(last.message).toContain("connection did not work");
    expect(done(await h.setup.view())).toMatchObject({ connection: false, handlers: true });
  });

  it("fails clearly when Cliq cannot be reached or refuses, and ticks nothing", async () => {
    const h = harness();
    h.reply(() => new Response("nope", { status: 500 }));
    const last = await h.setup.check();
    expect(last.ok).toBe(false);
    expect(last.message).toContain("Cliq returned 500");
    expect(done(await h.setup.view())).toMatchObject({ connection: false, handlers: false });
    h.reply(() => new Response(JSON.stringify({ ok: false, error: "bad signature" })));
    expect((await h.setup.check()).message).toContain("bad signature");
  });

  it("refuses to check before the cards setup is done, without calling Cliq", async () => {
    const h = harness({ env: false });
    const last = await h.setup.check();
    expect(last.ok).toBe(false);
    expect(h.fetchImpl).not.toHaveBeenCalled();
  });

  it("never logs the secret, the webhook key or the handler code", async () => {
    const h = harness();
    const seen: string[] = [];
    for (const level of ["info", "warn", "error", "debug"] as const) {
      vi.spyOn(logger, level).mockImplementation(((...a: unknown[]) => void seen.push(JSON.stringify(a))) as never);
    }
    h.reply(() => new Response("x", { status: 502 }));
    await h.setup.check();
    await h.setup.view();
    const all = seen.join("\n");
    expect(all).not.toContain(SECRET);
    expect(all).not.toContain("KEY123");
    expect((await h.setup.check()).message).not.toContain("KEY123");
  });
});

describe("what a create and a repair learn", () => {
  it("a new channel the handler put the bot in, with threads on, shows both at once and nudges the host", async () => {
    const h = harness();
    h.reply(
      () =>
        new Response(
          JSON.stringify({ ok: true, chat_id: "CT_5", unique_name: "squeakalpha", bot_added: true, threads: true }),
        ),
    );
    const bound = await h.setup.bind(h.ids.alpha!);
    expect(bound.ok && bound.message).toBe("Channel squeakalpha created and the Squeak bot is in it.");
    const v = await h.setup.view();
    expect(v.bindings[0]).toMatchObject({ botInChannel: true, threads: true });
    expect(h.reloads).toBe(1);
  });

  it("a new channel Cliq would not add the bot to says to add it by hand, and threads that did not take show off", async () => {
    const h = harness();
    h.reply(
      () =>
        new Response(
          JSON.stringify({ ok: true, chat_id: "CT_6", unique_name: "squeakalpha", bot_added: false, threads: false }),
        ),
    );
    const bound = await h.setup.bind(h.ids.alpha!);
    expect(bound.ok && bound.message).toContain("Add the Squeak bot to it");
    const v = await h.setup.view();
    expect(v.bindings[0]).toMatchObject({ botInChannel: false, threads: false });
  });

  it("repair signs a repair for the linked channel and records the bot and threads it learned", async () => {
    const h = harness();
    h.reply(
      () =>
        new Response(
          JSON.stringify({ ok: true, chat_id: "CT_7", unique_name: "squeakalpha", bot_added: false, threads: false }),
        ),
    );
    await h.setup.bind(h.ids.alpha!);
    h.reply(
      () => new Response(JSON.stringify({ ok: true, v: CURRENT, bot_added: true, threads: true, threads_on: true })),
    );
    expect(await h.setup.repair(h.ids.alpha!)).toEqual({ ok: true, message: "Fixed." });
    expect(JSON.parse(h.calls.at(-1)!.box)).toMatchObject({ op: "repair", channel: "squeakalpha", chat: "CT_7" });
    const v = await h.setup.view();
    expect(v.bindings[0]).toMatchObject({ botInChannel: true, threads: true });
  });

  it("repair says which half Cliq refused, and an old handler that does not know the op", async () => {
    const h = harness();
    h.reply(() => new Response(JSON.stringify({ ok: true, chat_id: "CT_8", unique_name: "squeakalpha" })));
    await h.setup.bind(h.ids.alpha!);
    const answer = (body: Record<string, unknown>) => h.reply(() => new Response(JSON.stringify(body)));
    answer({ ok: true, v: CURRENT, bot_added: false, threads: true, threads_on: true });
    const noBot = await h.setup.repair(h.ids.alpha!);
    expect(!noBot.ok && noBot.reason).toContain("would not add the bot");
    answer({ ok: true, v: CURRENT, bot_added: true, threads: true, threads_on: false });
    const noThreads = await h.setup.repair(h.ids.alpha!);
    expect(!noThreads.ok && noThreads.reason).toContain("would not turn threads on");
  });

  it("repair gives each odd answer its own reason: refused, stale handler, missing field", async () => {
    const h = harness();
    h.reply(() => new Response(JSON.stringify({ ok: true, chat_id: "CT_8", unique_name: "squeakalpha" })));
    await h.setup.bind(h.ids.alpha!);
    const reason = async (body: Record<string, unknown>) => {
      h.reply(() => new Response(JSON.stringify(body)));
      const out = await h.setup.repair(h.ids.alpha!);
      return out.ok ? "ok" : out.reason;
    };
    expect(await reason({ ok: false, error: "Cliq refused the channel" })).toBe(
      "Cliq refused: Cliq refused the channel",
    );
    expect(await reason({ ok: true, bot_added: true, threads: true })).toContain("out of date");
    expect(await reason({ ok: true, v: 4, bot_added: true, threads: true })).toContain("out of date");
    expect(await reason({ ok: true, v: CURRENT, threads_on: true })).toBe("Cliq's answer was missing bot_added.");
    expect(await reason({ ok: true, v: CURRENT, bot_added: true })).toBe("Cliq's answer was missing threads_on.");
  });

  it("repair logs the answer's key names and handler version, never values", async () => {
    const h = harness();
    h.reply(() => new Response(JSON.stringify({ ok: true, chat_id: "CT_8", unique_name: "squeakalpha" })));
    await h.setup.bind(h.ids.alpha!);
    const info = vi.spyOn(logger, "info");
    h.reply(
      () => new Response(JSON.stringify({ ok: true, v: CURRENT, bot_added: true, threads_on: true, secretish: "x1" })),
    );
    await h.setup.repair(h.ids.alpha!);
    const call = info.mock.calls.find((c) => c[0] === "cliq mirror repair answer");
    expect(call?.[1]).toEqual({ keys: ["botAdded", "ok", "threadsOn", "v"], v: CURRENT });
  });

  it("repair refuses a Pond that is not linked, without calling Cliq", async () => {
    const h = harness();
    const before = h.calls.length;
    expect(await h.setup.repair(h.ids.beta!)).toEqual({ ok: false, reason: "That Pond is not linked." });
    expect(h.calls).toHaveLength(before);
  });
});

describe("participation", () => {
  it("ticks once a signed room or joined record arrives, and marks the channel's bot as in it", async () => {
    const h = harness();
    h.reply(() => new Response(JSON.stringify({ ok: true, chat_id: "CT_9", unique_name: "squeakalpha" })));
    const bound = await h.setup.bind(h.ids.alpha!);
    expect(bound.ok).toBe(true);
    let v = await h.setup.view();
    expect(done(v).participation).toBe(false);
    expect(v.bindings[0]).toMatchObject({ channelName: "squeakalpha", chatId: "CT_9", botInChannel: false });
    h.setup.joined("CT_9");
    v = await h.setup.view();
    expect(done(v).participation).toBe(true);
    expect(v.bindings[0]!.botInChannel).toBe(true);
  });

  it("the inbox hooks tell the setup: a room record is heard, a joined record is noted, a result is delivered", async () => {
    const h = harness();
    const send = vi.fn(async () => ({ ok: true }));
    const hooks = mirrorHooks(send, h.setup);
    await hooks.onRoom({
      id: "1",
      kind: "room",
      arg: "",
      msgid: null,
      body: "hi",
      userId: "1",
      sentAt: null,
      room: { chatId: "CT_2", channelId: "P", orgId: "o", name: "x", messageId: "1_2", replyToId: null },
    });
    expect(done(await h.setup.view()).participation).toBe(true);
    hooks.onJoined({
      id: "2",
      kind: "joined",
      arg: "",
      msgid: null,
      body: "",
      userId: "1",
      sentAt: null,
      room: { chatId: "CT_3", channelId: "P", orgId: "", name: "", messageId: "", replyToId: null },
    });
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("link and unlink", () => {
  it("links a Pond through the bridge, lists it newest first, and removes it from the Ponds to link", async () => {
    const h = harness();
    h.reply(() => new Response(JSON.stringify({ ok: true, chat_id: "CT_1", unique_name: "squeakalpha" })));
    const first = await h.setup.bind(h.ids.alpha!);
    expect(first).toMatchObject({ ok: true, channelName: "squeakalpha" });
    expect(first.ok && first.message).toContain("Channel squeakalpha created. Add the Squeak bot to it");
    expect(JSON.parse(h.calls[0]!.box)).toMatchObject({ op: "create-channel", name: "Squeak alpha" });
    h.now.t += 60_000;
    h.reply(() => new Response(JSON.stringify({ ok: true, chat_id: "CT_2", unique_name: "squeakbeta" })));
    await h.setup.bind(h.ids.beta!);
    const v = await h.setup.view();
    expect(v.bindings.map((b) => b.pondName)).toEqual(expect.arrayContaining(["alpha", "beta"]));
    expect(v.ponds).toEqual([]);
    expect(done(v).pond).toBe(true);
    expect(v.bindings[0]!.since >= v.bindings[1]!.since).toBe(true);
  });

  it("links a Pond when Cliq answers only {user_ids} and the result arrives as a relay record", async () => {
    const h = harness();
    h.reply(() => {
      const sent = JSON.parse(h.calls.at(-1)!.box) as { id: string };
      // The handler's signed result record, as the inbox hands it over a moment later.
      setTimeout(
        () => h.setup.deliverResult(sent.id, JSON.stringify({ ok: true, chat_id: "CT_7", unique_name: "squeakalpha" })),
        5,
      );
      return new Response(JSON.stringify({ user_ids: ["9001"] }));
    });
    const outcome = await h.setup.bind(h.ids.alpha!);
    expect(outcome).toMatchObject({ ok: true, channelName: "squeakalpha", chatId: "CT_7" });
    expect((await h.setup.view()).bindings.map((b) => b.pondName)).toEqual(["alpha"]);
  });

  it("says why a refused channel failed when the refusal arrives as a relay record", async () => {
    const h = harness();
    h.reply(() => {
      const sent = JSON.parse(h.calls.at(-1)!.box) as { id: string };
      setTimeout(
        () => h.setup.deliverResult(sent.id, JSON.stringify({ ok: false, error: "Cliq refused the channel" })),
        5,
      );
      return new Response(JSON.stringify({ user_ids: ["9001"] }));
    });
    const outcome = await h.setup.bind(h.ids.alpha!);
    expect(outcome).toMatchObject({ ok: false });
    expect(!outcome.ok && outcome.reason).toContain("Cliq refused the channel");
  });

  it("refuses an unknown or already linked Pond without calling Cliq again", async () => {
    const h = harness();
    expect(await h.setup.bind("nope")).toEqual({ ok: false, reason: "That Pond is not on this Mac." });
    expect(await h.setup.bind("")).toMatchObject({ ok: false });
    expect(h.fetchImpl).not.toHaveBeenCalled();
    h.reply(() => new Response(JSON.stringify({ ok: true, chat_id: "CT_1", unique_name: "squeakalpha" })));
    await h.setup.bind(h.ids.alpha!);
    expect(await h.setup.bind(h.ids.alpha!)).toEqual({ ok: false, reason: "That Pond is linked already." });
    expect(h.fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("says why a failed link failed and records nothing", async () => {
    const h = harness();
    h.reply(() => new Response(JSON.stringify({ ok: false, error: "Cliq refused the channel" })));
    const out = await h.setup.bind(h.ids.alpha!);
    expect(out.ok).toBe(false);
    expect(!out.ok && out.reason).toContain("Cliq refused the channel");
    expect((await h.setup.view()).bindings).toEqual([]);
  });

  it("refuses to link before the cards setup is done", async () => {
    const h = harness({ env: false });
    expect((await h.setup.bind(h.ids.alpha!)).ok).toBe(false);
    expect(h.fetchImpl).not.toHaveBeenCalled();
  });

  it("unlink drops the binding, keeps the Cliq channel, and says so; a Pond that is not linked is refused", async () => {
    const h = harness();
    h.reply(() => new Response(JSON.stringify({ ok: true, chat_id: "CT_1", unique_name: "squeakalpha" })));
    await h.setup.bind(h.ids.alpha!);
    const out = await h.setup.unbind(h.ids.alpha!);
    expect(out.ok && out.message).toContain("still in Cliq");
    const v = await h.setup.view();
    expect(v.bindings).toEqual([]);
    expect(v.ponds.map((p) => p.pondName)).toContain("alpha");
    expect(await h.setup.unbind(h.ids.alpha!)).toEqual({ ok: false, reason: "That Pond is not linked." });
    // Cliq was only called to create the channel, never to delete it.
    expect(h.fetchImpl).toHaveBeenCalledTimes(1);
  });
});
