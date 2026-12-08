// Characterisation of what SqueakApp wires (05.12): the same answers from the control routes, the same Telegram and
// Cliq routing, before and after the voice, Telegram and Cliq wiring moved out of app.ts. Built on the real app with
// nothing started but the loopback ingress; nothing leaves the machine.
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readVoiceConfig, readVoiceRelayConfig } from "../voice/config.js";
import { SqueakApp } from "./app.js";
import { inertMachine, type SqueakMachine } from "./machine.js";
import type { SqueakConfig } from "./config.js";

interface Harness {
  app: SqueakApp;
  base: string;
  auth: Record<string, string>;
  dir: string;
}

const harnesses: Harness[] = [];
const realFetch = globalThis.fetch;

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

function baseConfig(dir: string, hookPort: number, over: Partial<SqueakConfig> = {}): SqueakConfig {
  return {
    botToken: null,
    allowedChatIds: null,
    dbPath: path.join(dir, "state.db"),
    supportDir: dir,
    workspacesRoot: path.join(dir, "workspaces"),
    defaultFallbackModel: "sonnet",
    defaultPermissionMode: "default",
    claudeBin: "claude",
    codexBin: "codex",
    handsAppPath: null,
    remoteProjectId: null,
    remoteDatabaseUrl: null,
    remoteVerbose: false,
    legacyShared: false,
    remoteLocal: false,
    remoteLocalPort: 0,
    caffeinate: false,
    caffeinateOnPower: false,
    cliqWebhookUrl: null,
    voice: null,
    voiceRelay: null,
    voiceWhisperModel: path.join(dir, "whisper", "ggml-base.en.bin"),
    cliqTwoWay: null,
    pollTimeoutSeconds: 30,
    hookPort,
    pollIntervalMs: 60_000,
    activeWindowMs: 86_400_000,
    idleAfterMs: 600_000,
    contextPressurePercent: 80,
    awakeSafety: { lowPowerPercent: 40, endPercent: 10 },
    codexQuotaWarnPercent: 85,
    envFilePath: path.join(dir, ".env"),
    ...over,
  };
}

async function make(
  over: (dir: string) => Partial<SqueakConfig> = () => ({}),
  machine: SqueakMachine = inertMachine(),
): Promise<Harness> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squeak-app-wiring-"));
  const port = await freePort();
  const app = new SqueakApp(baseConfig(dir, port, over(dir)), machine);
  const ingress = (app as unknown as { runtime: { ingress: { start(): Promise<void> } } }).runtime.ingress;
  await ingress.start();
  const token = fs.readFileSync(path.join(dir, "hook-token"), "utf8").trim();
  const harness = { app, base: `http://127.0.0.1:${port}`, auth: { "x-squeak-token": token }, dir };
  harnesses.push(harness);
  return harness;
}

async function get(h: Harness, route: string): Promise<{ status: number; body: unknown }> {
  const res = await realFetch(h.base + route, { headers: h.auth });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function post(h: Harness, route: string, body: unknown): Promise<{ status: number; body: unknown }> {
  const res = await realFetch(h.base + route, {
    method: "POST",
    headers: { ...h.auth, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

beforeEach(() => {
  // The gateway mode asks its relay where the pin stands at construction; nothing may leave the machine.
  vi.stubGlobal("fetch", (input: unknown, init?: unknown) => {
    const url = String(input instanceof Request ? input.url : input);
    // The owner's live session host (8479) is never reached from a test.
    return url.startsWith("http://127.0.0.1:") && !url.startsWith("http://127.0.0.1:8479")
      ? realFetch(input as string, init as RequestInit)
      : Promise.reject(new Error("offline"));
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  while (harnesses.length > 0) {
    const h = harnesses.pop()!;
    await h.app.stop();
    fs.rmSync(h.dir, { recursive: true, force: true });
  }
});

const RELAY_ENV = {
  SQUEAK_VOICE_RELAY_CHANNEL: "c".repeat(22),
  SQUEAK_VOICE_RELAY_KEY: Buffer.alloc(32, 7).toString("base64"),
};

describe("a Mac with no voice set up", () => {
  it("answers the voice view in the off mode, with the natural voice not installed", async () => {
    const h = await make();
    const { status, body } = await get(h, "/control/voice");
    expect(status).toBe(200);
    const view = body as Record<string, unknown>;
    expect(view).toMatchObject({
      mode: "off",
      callee: null,
      defaultCallee: null,
      pin: "unknown",
      pause: null,
      enabled: false,
      offerWaitingChat: false,
      menusByVoice: expect.any(Boolean),
      newChatModel: null,
      chatModels: expect.any(Array),
      favorites: [],
      workspaces: [],
    });
    expect(view.persona).toMatchObject({ customLinesByClaude: true });
    expect(view).not.toHaveProperty("gateway");
    expect(view).not.toHaveProperty("lastTest");
    expect(view.natural).toMatchObject({ installed: false, enabled: expect.any(Boolean) });
    expect(Object.keys(view).sort()).toEqual([
      "callee",
      "chatModels",
      "defaultCallee",
      "enabled",
      "favorites",
      "hold",
      "menusByVoice",
      "mode",
      "natural",
      "newChatModel",
      "offerWaitingChat",
      "pause",
      "persona",
      "pin",
      "setup",
      "workspaces",
    ]);
    expect(view.setup).toMatchObject({ ready: false, left: expect.any(Number) });
  });

  it("refuses a test call and a pin change, and reports no call in progress", async () => {
    const h = await make();
    expect((await post(h, "/control/voice", { test: true })).body).toEqual({
      error: "Phone calls are not set up on this Mac.",
    });
    expect(
      (await post(h, "/control/voice", { pin: { action: "change", current: "1234", next: "5678" } })).body,
    ).toEqual({
      error: "Phone calls are not set up on this Mac.",
    });
    expect((await post(h, "/control/voice", { pin: { action: "nope" } })).body).toEqual({
      error: "A pin is 4 to 12 digits.",
    });
    expect((await get(h, "/control/voice/busy")).body).toEqual({ busy: false });
  });

  it("answers the gateway routes without a relay and the empty calls list", async () => {
    const h = await make();
    expect((await get(h, "/control/voice/gateway")).body).toMatchObject({ pairing: null });
    expect((await post(h, "/control/voice/gateway/check", {})).body).toMatchObject({
      error: "Phone calls don't go through a Home Assistant add-on on this Mac.",
    });
    expect((await post(h, "/control/voice/gateway/update", {})).status).toBe(503);
    expect((await get(h, "/control/voice/calls")).body).toMatchObject({ calls: [] });
  });

  it("keeps the notify and channels routes as they were", async () => {
    const h = await make();
    expect((await get(h, "/control/notify")).body).toMatchObject({
      channels: { telegram: false, cliq: false },
      pushedToday: expect.anything(),
    });
    expect((await get(h, "/control/channels")).body).toMatchObject({
      telegram: { configured: false },
      cliq: { oneWay: false, twoWay: false },
      phone: { enabled: false },
    });
  });
});

describe("a Mac that places calls itself (direct mode)", () => {
  const direct = (dir: string): Partial<SqueakConfig> => ({
    voice: readVoiceConfig(
      {
        SQUEAK_VOICE_HOST: "pbx.example.test",
        SQUEAK_VOICE_EXTENSION: "801",
        SQUEAK_VOICE_PASSWORD: "secret",
        SQUEAK_VOICE_CALLEE: "802",
        SQUEAK_VOICE_PIN: "1234",
        SQUEAK_VOICE_BARESIP: "/usr/bin/true",
      },
      dir,
    ),
  });

  it("is direct, on, with the keeper's pin state and policy, and a test call is refused while it is off", async () => {
    const h = await make(direct);
    const view = (await get(h, "/control/voice")).body as Record<string, unknown>;
    expect(view).toMatchObject({ mode: "direct", callee: null, defaultCallee: "802", enabled: true });
    expect(view.pin).toBe("set");
    expect(view.policy).toEqual({ outgoing: "ask", incoming: "ask" });
    expect(view).not.toHaveProperty("gateway");
    // Turning calls off and on again goes through the same store and shows in the view.
    const off = await post(h, "/control/voice", { enabled: false });
    expect(off.body).toMatchObject({ enabled: false });
    expect((await post(h, "/control/voice", { test: true })).body).toEqual({
      error: "Phone calls are off. Add them in Extensions first.",
    });
  });

  it("changes the pin through the keeper, and refuses a wrong current pin", async () => {
    const h = await make(direct);
    expect(
      (await post(h, "/control/voice", { pin: { action: "change", current: "0000", next: "5678" } })).body,
    ).toEqual({
      error: "That is not your current pin.",
    });
    const done = await post(h, "/control/voice", { pin: { action: "change", current: "1234", next: "5678" } });
    expect(done.body).toMatchObject({ mode: "direct", pin: "set" });
  });
});

describe("a Mac whose calls go through the add-on (gateway mode)", () => {
  const gateway = (): Partial<SqueakConfig> => ({
    remoteDatabaseUrl: "https://squeak-wiring-test.firebaseio.com",
    voiceRelay: readVoiceRelayConfig(RELAY_ENV),
  });

  it("is gateway with the add-on's view, and answers the check and update routes through the relay line", async () => {
    const h = await make(gateway);
    const view = (await get(h, "/control/voice")).body as Record<string, unknown>;
    expect(view).toMatchObject({ mode: "gateway", enabled: true, pin: "unknown" });
    expect(view.gateway).toMatchObject({ updateAvailable: false });
    const route = (await get(h, "/control/voice/gateway")).body as Record<string, unknown>;
    expect(Object.keys(route).sort()).toEqual(["pairing", "status", "updateAvailable"]);
    expect((await post(h, "/control/voice/gateway/update", {})).body).toMatchObject({
      error: "The add-on is already on the newest version.",
    });
  });

  it("says why the call-in inbox is off (no speech model) and that nothing is busy", async () => {
    const h = await make(gateway);
    expect((await get(h, "/control/voice/busy")).body).toEqual({ busy: false });
    expect((h.app as unknown as { memoInbox: unknown }).memoInbox ?? null).toBeNull();
  });
});

describe("Telegram routing", () => {
  type Spy = { calls: unknown[][]; fn: (...args: unknown[]) => Promise<unknown> };
  const spy = (result: unknown = undefined): Spy => {
    const calls: unknown[][] = [];
    return {
      calls,
      fn: async (...args: unknown[]) => {
        calls.push(args);
        return result;
      },
    };
  };

  async function telegramApp(allowed = [7]) {
    const h = await make(() => ({ botToken: "123:abc", allowedChatIds: new Set(allowed) }));
    const sent = spy();
    const answered = spy();
    const callback = spy({ notice: "tapped" });
    const radar = spy();
    const reply = spy(false);
    const refresh = spy({ sessions: [], active: [], attention: [] });
    const internals = h.app as unknown as Record<string, unknown>;
    // The Telegram host (src/telegram/telegram-host.ts) holds the client; the controller is read when used.
    const host = internals.telegramHost as Record<string, unknown>;
    host.telegram = { sendMessage: sent.fn, answerCallbackQuery: answered.fn };
    internals.telegram = host.telegram;
    internals.controller = { handleCallback: callback.fn, showRadar: radar.fn, handleReplyMessage: reply.fn };
    (internals.runtime as { monitor: { refresh: unknown } }).monitor.refresh = refresh.fn;
    const handle = (update: unknown): Promise<void> =>
      (host as unknown as { handleUpdate(u: unknown): Promise<void> }).handleUpdate(update);
    return { h, sent, answered, callback, radar, reply, handle };
  }

  const text = (chatId: number, body: string, extra: Record<string, unknown> = {}) => ({
    update_id: 1,
    message: { message_id: 10, chat: { id: chatId, type: "private" }, text: body, ...extra },
  });

  it("shows the radar for /start, /radar and /status, and /radar@bot", async () => {
    const t = await telegramApp();
    for (const command of ["/start", "/radar", "/status", "/radar@squeak_bot"]) await t.handle(text(7, command));
    expect(t.radar.calls).toHaveLength(4);
    expect(t.radar.calls[0]![0]).toEqual({ chatId: 7, messageThreadId: null });
  });

  it("snoozes and unmutes through the card callbacks and says so", async () => {
    const t = await telegramApp();
    await t.handle(text(7, "/snooze"));
    await t.handle(text(7, "/mute"));
    await t.handle(text(7, "/unmute"));
    expect(t.callback.calls.map((call) => call[1])).toEqual(["fleet:mute:60", "fleet:mute:60", "fleet:unmute"]);
    expect(t.sent.calls.map((call) => call[1])).toEqual(["Snoozed for an hour.", "Snoozed for an hour.", "Unmuted."]);
  });

  it("answers /help and /hooks in text and anything else with the way to answer a chat", async () => {
    const t = await telegramApp();
    await t.handle(text(7, "/help"));
    await t.handle(text(7, "/hooks"));
    await t.handle(text(7, "hello"));
    await t.handle(text(7, "hello", { reply_to_message: { message_id: 3 } }));
    const said = t.sent.calls.map((call) => String(call[1]));
    expect(said[0]).toContain("**Squeak** watches every coding agent");
    expect(said[1]).toMatch(/^\*\*Hooks: (installed|not installed)\*\*/);
    expect(said[2]).toBe(
      "To answer a chat, swipe left on its card and reply, or tap Reply. /radar shows what is running.",
    );
    // A reply to a card that is not an answer target gets the other line, never the radar.
    expect(said[3]).toBe("That message is not one I can answer through. Reply to a card, or tap its Reply button.");
    expect(t.radar.calls).toHaveLength(0);
    expect(t.reply.calls[0]).toEqual([{ chatId: 7, messageThreadId: null }, 3, "hello"]);
  });

  it("treats a /usage as a usage card from a fresh refresh", async () => {
    const t = await telegramApp();
    await t.handle(text(7, "/usage"));
    expect(t.sent.calls).toHaveLength(1);
    expect(typeof t.sent.calls[0]![1]).toBe("string");
  });

  it("acts on a button tap from an allowed chat, answers the tap, and sends the notice", async () => {
    const t = await telegramApp();
    await t.handle({
      update_id: 2,
      callback_query: {
        id: "cb1",
        data: "fleet:x",
        message: { message_id: 55, chat: { id: 7, type: "private" }, message_thread_id: 9 },
      },
    });
    expect(t.answered.calls).toEqual([["cb1"]]);
    expect(t.callback.calls).toEqual([[{ chatId: 7, messageThreadId: 9 }, "fleet:x", 55]]);
    expect(t.sent.calls.map((call) => [call[0], call[1], call[2]])).toEqual([[7, "tapped", { message_thread_id: 9 }]]);
  });

  it("ignores a chat that is not allowed, but remembers it for the app to offer", async () => {
    const t = await telegramApp();
    await t.handle(text(99, "/radar"));
    await t.handle({
      update_id: 3,
      callback_query: { id: "cb2", data: "fleet:x", message: { message_id: 1, chat: { id: 99, type: "private" } } },
    });
    expect(t.radar.calls).toHaveLength(0);
    expect(t.callback.calls).toHaveLength(0);
    expect(t.sent.calls).toHaveLength(0);
    const candidates = (await get(t.h, "/control/telegram/candidates")).body as { chats: Array<{ id: number }> };
    expect(candidates.chats.map((chat) => chat.id)).toEqual([99]);
  });
});

describe("Cliq", () => {
  it("is off without a webhook, and off (not a crash) with a bad one", async () => {
    const none = await make();
    expect((none.app as unknown as { cliq: { active(): boolean } }).cliq.active()).toBe(false);
    const bad = await make(() => ({ cliqWebhookUrl: "not a url" }));
    expect((bad.app as unknown as { cliq: { active(): boolean } }).cliq.active()).toBe(false);
  });

  it("is a channel with a good webhook, and the one-way status says so", async () => {
    const h = await make(() => ({ cliqWebhookUrl: "https://cliq.zoho.in/api/v2/bots/squeak/incoming?zapikey=k" }));
    expect((h.app as unknown as { cliq: { active(): boolean } }).cliq.active()).toBe(true);
    expect((await get(h, "/control/channels")).body).toMatchObject({ cliq: { oneWay: true, twoWay: false } });
  });
});

describe("Cliq secrets on the wire", () => {
  const SECRETS = {
    relaySecret: "wire-test-relay-secret-0123456789abcdef",
    zapikey: "wire-test-zapikey-0123456789",
    ownerId: "wire-test-owner-8800112233",
    ownerEmail: "wire.owner@example.invalid",
  };

  it("keeps the secrets out of /state and every unauthenticated answer, and out of the logs on the token-gated ones", async () => {
    const logs: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => void logs.push(args.join(" ")));
    const h = await make(() => ({
      cliqWebhookUrl: `https://cliq.zoho.in/api/v2/bots/squeak/message?zapikey=${SECRETS.zapikey}`,
      cliqTwoWay: {
        projectId: null,
        relayId: "wire-test-relay-id",
        relaySecret: SECRETS.relaySecret,
        ownerId: SECRETS.ownerId,
        ownerEmail: SECRETS.ownerEmail,
      },
    }));
    const bodies: string[] = [];
    for (const route of [
      "/state",
      "/control/channels",
      "/control/cliq/handlers",
      "/control/cliq/mirror",
      "/control/cliq/links",
    ]) {
      // No token: refused, and the refusal says nothing about Cliq.
      const bare = await realFetch(h.base + route);
      bodies.push(await bare.text());
      // /state is open on loopback by design (no secrets in it); every /control route needs the token.
      expect(route === "/state" ? [200] : [401, 403], route).toContain(bare.status);
      expect(bare.headers.get("access-control-allow-origin"), route).toBeNull();
    }
    // With the token the setup routes may show their own text (the owner pasting it); /state and /control/channels never do.
    for (const route of ["/state", "/control/channels"]) {
      const res = await realFetch(h.base + route, { headers: h.auth });
      bodies.push(await res.text());
    }
    spy.mockRestore();
    const wire = bodies.join("\n");
    const logged = logs.join("\n");
    for (const value of Object.values(SECRETS)) {
      expect(wire).not.toContain(value);
      expect(logged).not.toContain(value);
    }
  });
});

describe("Mac-changing routes go through the injected machine", () => {
  it("POST /control/power reaches the injected power system, never pmset", async () => {
    const set = vi.fn(async () => ({ ok: true, stderr: "" }));
    const machine = inertMachine();
    machine.power = {
      read: async () => ({ mode: "auto", available: ["auto", "low", "high"] }),
      ruleInstalled: async () => true,
      set,
    };
    const h = await make(() => ({}), machine);
    await post(h, "/control/power", { choice: "high" });
    expect(set).toHaveBeenCalledWith(2);
  });
});
