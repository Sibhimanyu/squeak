// Characterisation of the control table and the machine group SqueakApp wires (05.12c): every `/control/*` route the
// table feeds, with its gating, request shapes and answers, and the awake / heat / lid / hotspot behaviour reached
// through them, with the Mac's own inputs (power, fans, sudo, caffeinate) stubbed. Built on the real app with nothing
// started but the loopback ingress. Must stay green, unedited, while the table and the group move out of app.ts.
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mac = vi.hoisted(() => ({
  power: {
    percent: 80,
    onBattery: false,
    thermal: null,
    lowPower: false,
    watts: null,
    lidClosed: false,
    hasBattery: true,
    batteryTemp: 30,
  } as Record<string, unknown>,
  die: 50 as number | null,
  lidRule: false,
  keepAwake: [] as boolean[],
  spawned: [] as string[][],
  backstops: 0,
  energyMode: "auto" as "auto" | "low" | "high",
  energySets: [] as number[],
}));

vi.mock("../machine/caffeinate.js", () => ({
  Caffeinator: class {
    setKeepAwake(on: boolean) {
      mac.keepAwake.push(on);
    }
    holdOnPower() {}
    update() {}
    stop() {}
  },
}));
vi.mock("../machine/lid-sleep.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../machine/lid-sleep.js")>()),
  LidSleepGuard: class {
    ruleInstalled = async () => mac.lidRule;
    sleepDisabled = async () => null;
    disableSleep = async () => undefined;
    restoreSleep = async () => true;
    lowPowerOn = async () => false;
    lowPowerOff = async () => undefined;
    updateUntil = () => undefined;
    recover = async () => undefined;
    overrideActive = () => false;
    setRestorePower = () => undefined;
  },
}));
vi.mock("../machine/awake-backstop.js", () => ({
  ensureBackstop: async () => {
    mac.backstops += 1;
  },
}));
vi.mock("../machine/hotspot.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../machine/hotspot.js")>()),
  macHotspotSystem: () => ({
    wifiDevice: async () => null,
    address: async () => null,
    online: async () => true,
    join: async () => null,
    cycle: async () => undefined,
    readPassword: async () => null,
    storePassword: async () => undefined,
  }),
}));
vi.mock("../machine/mac-controls.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../machine/mac-controls.js")>()),
  macControlsSystem: () => ({
    volume: async () => ({ volume: 30, muted: false }),
    setVolume: async () => true,
    setMuted: async () => true,
    brightness: async () => 0.5,
    setBrightness: async () => true,
    displaySleep: async () => true,
    wakeScreen: async () => true,
    holdScreen: () => true,
    mediaPlaying: async () => false,
    running: async () => null,
    installed: async () => [],
    icons: async () => ({}),
    openApp: async () => true,
    quitApp: async () => true,
    systemKey: async () => null,
  }),
}));
vi.mock("../fleet/claude-accounts.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../fleet/claude-accounts.js")>()),
  ClaudeAccountSwitcher: class {
    list() {
      return { available: true, current: "work", accounts: [{ name: "work" }, { name: "pro" }] };
    }
    async use(name: unknown) {
      return name === "pro" ? { ok: true, current: "pro" } : { ok: false, reason: "That isn't a Claude account." };
    }
  },
}));
vi.mock("../usage/claude-usage-api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../usage/claude-usage-api.js")>()),
  fetchClaudeUsage: async () => ({ ok: false, error: "stubbed" }),
}));
vi.mock("../fleet/hands-grants.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../fleet/hands-grants.js")>()),
  HandsGrantsReader: class {
    async read() {
      return { outdated: true };
    }
  },
}));

import { SqueakApp } from "./app.js";
import type { SqueakConfig } from "./config.js";
import { inertMachine, type SqueakMachine } from "./machine.js";

interface Harness {
  app: SqueakApp;
  port: number;
  base: string;
  token: string;
  dir: string;
}

const harnesses: Harness[] = [];
const realFetch = globalThis.fetch;
const telegramCalls: Array<{ method: string; body: Record<string, unknown> }> = [];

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

/** Every real Mac effect inert (machine.ts), the ones these tests drive replaced by the `mac` stand-ins. */
function macMachine(): SqueakMachine {
  return {
    ...inertMachine(),
    readPower: async () => mac.power as never,
    heat: {
      read: async () => ({ die: mac.die, fans: [] }),
      fanControl: async () => false,
      setFans: async () => true,
      processes: async () => [],
      slow: async () => true,
    },
    power: {
      read: async () => ({ mode: mac.energyMode, available: ["auto", "low", "high"] }),
      ruleInstalled: async () => true,
      set: async (value: 0 | 1 | 2) => {
        mac.energySets.push(value);
        mac.energyMode = (["auto", "low", "high"] as const)[value];
        return { ok: true, stderr: "" };
      },
    },
    holdScreen: (on) => {
      if (on) mac.spawned.push(["/usr/bin/caffeinate", "-d", "-w", String(process.pid)]);
    },
  };
}

async function make(over: Partial<SqueakConfig> = {}): Promise<Harness> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squeak-app-control-"));
  // Nothing may reach the owner's real files: the `.env` the Cliq handlers rewrite, and anything under the home folder.
  vi.stubEnv("SQUEAK_ENV_PATH", path.join(dir, ".env"));
  vi.stubEnv("HOME", dir);
  const port = await freePort();
  const app = new SqueakApp(baseConfig(dir, port, over), macMachine());
  const ingress = (app as unknown as { runtime: { ingress: { start(): Promise<void> } } }).runtime.ingress;
  await ingress.start();
  const token = fs.readFileSync(path.join(dir, "hook-token"), "utf8").trim();
  const harness = { app, port, base: `http://127.0.0.1:${port}`, token, dir };
  harnesses.push(harness);
  return harness;
}

interface Answer {
  status: number;
  text: string;
  body: unknown;
  headers: Headers;
}

async function call(h: Harness, method: string, route: string, body?: unknown, auth = true): Promise<Answer> {
  const res = await realFetch(h.base + route, {
    method,
    headers: { ...(auth ? { "x-squeak-token": h.token } : {}), "content-type": "application/json" },
    ...(body !== undefined && method !== "GET" ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    // plain text answer
  }
  return { status: res.status, text, body: parsed, headers: res.headers };
}

const get = (h: Harness, route: string) => call(h, "GET", route);
const post = (h: Harness, route: string, body: unknown = {}) => call(h, "POST", route, body);

/** `/state` as far as these tests read it. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type State = Record<string, any>;

async function stateOf(h: Harness): Promise<State> {
  const res = await realFetch(`${h.base}/state`);
  return (await res.json()) as State;
}

/** `/state` is reused for a moment (src/fleet/state-assembler.ts): read again until the assertions hold. */
async function inState(h: Harness, check: (state: State) => void): Promise<void> {
  await vi.waitFor(async () => check(await stateOf(h)), { interval: 100, timeout: 4000 });
}

beforeEach(() => {
  mac.power = {
    percent: 80,
    onBattery: false,
    thermal: null,
    lowPower: false,
    watts: null,
    lidClosed: false,
    hasBattery: true,
    batteryTemp: 30,
  };
  mac.die = 50;
  mac.lidRule = false;
  mac.keepAwake.length = 0;
  mac.spawned.length = 0;
  mac.backstops = 0;
  mac.energyMode = "auto";
  mac.energySets.length = 0;
  telegramCalls.length = 0;
  // Nothing leaves the machine; a Telegram send is recorded instead.
  vi.stubGlobal("fetch", (input: unknown, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    // The owner's live session host (8479) is never reached from a test.
    if (url.startsWith("http://127.0.0.1:") && !url.startsWith("http://127.0.0.1:8479"))
      return realFetch(input as string, init as RequestInit);
    const telegram = /api\.telegram\.org\/bot[^/]+\/(\w+)/.exec(url);
    if (telegram) {
      telegramCalls.push({ method: telegram[1]!, body: JSON.parse(String(init?.body ?? "{}")) });
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), {
          headers: { "content-type": "application/json" },
        }),
      );
    }
    return Promise.reject(new Error("offline"));
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  while (harnesses.length > 0) {
    const h = harnesses.pop()!;
    await h.app.stop();
    fs.rmSync(h.dir, { recursive: true, force: true });
  }
});

/** Every route the table feeds, by the method that reaches its handler. */
const CONTROL_ROUTES: Array<[string, string]> = [
  ["GET", "/control/cloud"],
  ["GET", "/control/remote/status"],
  ["GET", "/control/remote/account"],
  ["POST", "/control/remote/account/link"],
  ["POST", "/control/remote/account/settings"],
  ["POST", "/control/remote/account/unlink"],
  ["GET", "/control/remote/account/avatar"],
  ["POST", "/control/remote/approve/dev1"],
  ["POST", "/control/remote/reject/dev1"],
  ["POST", "/control/remote/revoke/dev1"],
  ["POST", "/control/remote/reset"],
  ["GET", "/control/workspaces"],
  ["POST", "/control/chats"],
  ["GET", "/control/workspace-repos"],
  ["POST", "/control/workspace-action"],
  ["GET", "/control/models"],
  ["GET", "/control/session/abc/message"],
  ["GET", "/control/session/abc/activity"],
  ["GET", "/control/session/abc/transcript"],
  ["GET", "/control/session/abc/changes"],
  ["GET", "/control/session/abc/changes/file?path=a"],
  ["GET", "/control/session/abc/subagent/12345678/activity"],
  ["GET", "/control/session/abc/queue"],
  ["POST", "/control/session/abc/queue/m1/promote"],
  ["POST", "/control/session/abc/queue/m1/cancel"],
  ["POST", "/control/session/abc/project"],
  ["POST", "/control/session/abc/archive"],
  ["POST", "/control/session/abc/stop-retrying"],
  ["POST", "/control/session/abc/reply"],
  ["POST", "/control/session/abc/stop"],
  ["POST", "/control/usage/claude-refresh"],
  ["GET", "/control/hands/grants"],
  ["GET", "/control/keep-awake/lid-rule"],
  ["GET", "/control/power/rule"],
  ["GET", "/control/heat/fan-rule"],
  ["POST", "/control/power"],
  ["POST", "/control/hotspot"],
  ["POST", "/control/keep-awake"],
  ["GET", "/control/notify"],
  ["GET", "/control/send-default"],
  ["GET", "/control/presets"],
  ["GET", "/control/claude-accounts"],
  ["POST", "/control/telegram/avatar"],
  ["GET", "/control/cliq/handlers"],
  ["POST", "/control/cliq/handlers/regenerate"],
  ["POST", "/control/cliq/handlers/retry"],
  ["GET", "/control/cliq/mirror"],
  ["POST", "/control/cliq/mirror/check"],
  ["POST", "/control/cliq/mirror/bind"],
  ["POST", "/control/cliq/mirror/unbind"],
  ["GET", "/control/flags"],
  ["GET", "/control/hooks"],
  ["GET", "/control/channels"],
  ["GET", "/control/telegram/candidates"],
  ["GET", "/control/voice"],
];

describe("the control table's gate", () => {
  it("refuses every route without the token, and without any CORS header", async () => {
    const h = await make();
    for (const [method, route] of CONTROL_ROUTES) {
      const refused = await call(h, method, route, method === "POST" ? {} : undefined, false);
      expect([method, route, refused.status, refused.text]).toEqual([method, route, 403, "forbidden"]);
      expect(refused.headers.get("access-control-allow-origin")).toBeNull();
      const wrong = await realFetch(h.base + route, { method, headers: { "x-squeak-token": "nope" } });
      expect([route, wrong.status]).toEqual([route, 403]);
    }
  });

  it("answers a token holder on every route without a CORS header, and an unknown path 404", async () => {
    const h = await make();
    for (const [method, route] of CONTROL_ROUTES) {
      // Regenerate rewrites the Cliq relay in `.env`; it has its own test below.
      if (route.endsWith("/regenerate")) continue;
      const answered = await call(h, method, route, method === "POST" ? {} : undefined);
      expect([method, route, answered.status === 403]).toEqual([method, route, false]);
      expect(answered.headers.get("access-control-allow-origin")).toBeNull();
    }
    expect((await get(h, "/control/nope")).status).toBe(404);
    const preflight = await realFetch(`${h.base}/control/notify`, {
      method: "OPTIONS",
      headers: { origin: "http://x" },
    });
    expect(preflight.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("answers the wrong method on a settings route with 405", async () => {
    const h = await make();
    expect((await call(h, "DELETE", "/control/notify")).status).toBe(405);
    expect((await call(h, "GET", "/control/keep-awake")).status).not.toBe(200);
  });
});

describe("a Mac with no phone channel", () => {
  it("answers the remote routes as not configured, and the account route with the hosted sign-in", async () => {
    const h = await make();
    for (const [method, route] of [
      ["GET", "/control/remote/status"],
      ["POST", "/control/remote/approve/dev1"],
      ["POST", "/control/remote/reject/dev1"],
      ["POST", "/control/remote/revoke/dev1"],
      ["POST", "/control/remote/reset"],
      ["POST", "/control/remote/account/unlink"],
      ["POST", "/control/remote/account/settings"],
    ] as const) {
      expect([route, (await call(h, method, route, {})).body]).toEqual([
        route,
        { configured: false, available: false },
      ]);
    }
    const account = (await get(h, "/control/remote/account")).body as Record<string, unknown>;
    expect(account).toEqual({ linked: false, signInUrl: expect.stringMatching(/^https:\/\//) });
    expect((await get(h, "/control/remote/account/avatar")).text).toBe("no photo");
  });

  it("links a ticket only on a channel that exists, and reads the one-step sign-in strictly", async () => {
    const h = await make();
    expect((await post(h, "/control/remote/account/link", { ticket: "t" })).body).toEqual({
      configured: false,
      available: false,
    });
    const unreadable = { ok: false, reason: "That sign-in could not be read. Sign in again." };
    // A token alone, a ticket with a token, a bad ticket, extra keys, and text that is not JSON.
    for (const body of [
      { token: "tok", a: 1, b: 2 },
      { ticket: "", token: "tok" },
      { ticket: "t".repeat(513), token: "tok" },
      { ticket: 1, token: "tok" },
      { ticket: "t", token: "k".repeat(1025) },
      { ticket: "t", token: 1 },
    ]) {
      expect([JSON.stringify(body).slice(0, 40), (await post(h, "/control/remote/account/link", body)).body]).toEqual([
        JSON.stringify(body).slice(0, 40),
        unreadable,
      ]);
    }
    const garbled = await realFetch(`${h.base}/control/remote/account/link`, {
      method: "POST",
      headers: { "x-squeak-token": h.token },
      body: "not json",
    });
    expect(await garbled.json()).toEqual(unreadable);
  });

  it("signs a token in on the hosted cloud (offline here, so it says so) and drops a ticket that cannot be used", async () => {
    const h = await make();
    const alone = (await post(h, "/control/remote/account/link", { token: "tok" })).body as Record<string, unknown>;
    expect(alone.ok).toBe(false);
    expect(typeof alone.reason).toBe("string");
    const both = (await post(h, "/control/remote/account/link", { ticket: "t", token: "tok" })).body as Record<
      string,
      unknown
    >;
    expect(both.ok).toBe(false);
    expect(both.reason).toBe(alone.reason);
    const hosted = (h.app as unknown as { hosted: { heldTicket(): string | null } }).hosted;
    expect(hosted.heldTicket()).toBeNull();
  });

  it("refuses a one-step sign-in on a Mac whose cloud is not the hosted one", async () => {
    const h = await make({ remoteDatabaseUrl: "https://squeak-control-test.firebaseio.com" });
    expect((await post(h, "/control/remote/account/link", { ticket: "t", token: "tok" })).body).toEqual({
      ok: false,
      reason: "Update Squeak, then sign in again.",
    });
  });
});

describe("a Mac with a phone channel", () => {
  const phone = { remoteDatabaseUrl: "https://squeak-control-test.firebaseio.com", remoteProjectId: "control-test" };

  it("answers the remote routes from the bridge", async () => {
    const h = await make(phone);
    const status = (await get(h, "/control/remote/status")).body as Record<string, unknown>;
    expect(status.available).toBe(true);
    expect((await post(h, "/control/remote/approve/dev1")).body).toEqual({ ok: false });
    expect((await post(h, "/control/remote/reject/dev1")).body).toEqual({ ok: false });
    expect((await post(h, "/control/remote/revoke/dev1")).body).toEqual({ ok: false });
    expect((await post(h, "/control/remote/reset")).body).toEqual({ ok: true });
    expect((await get(h, "/control/remote/account")).body).toMatchObject({ linked: false });
    expect((await get(h, "/control/channels")).body).toMatchObject({ phone: { enabled: true } });
  });

  it("links an account from a ticket through the bridge", async () => {
    const h = await make(phone);
    const linked = (await post(h, "/control/remote/account/link", { ticket: "t" })).body as Record<string, unknown>;
    expect(linked.ok).toBe(false);
    expect(typeof linked.reason).toBe("string");
  });
});

describe("the add-on and chat routes with no add-on on", () => {
  it("answers workspaces, models, repos and the workspace actions", async () => {
    const h = await make();
    expect((await get(h, "/control/workspaces")).body).toEqual({ workspaces: [] });
    expect((await get(h, "/control/workspace-repos")).body).toEqual({ repos: [] });
    const host = { ok: false, reason: "That needs an app Squeak reads. Add it in Squeak › Settings › Extensions." };
    expect((await post(h, "/control/chats", { workspaceId: "w" })).body).toEqual(host);
    expect((await post(h, "/control/workspace-action", { a: 1 })).body).toEqual(host);
    const models = (await get(h, "/control/models")).body as { models: Array<{ agent: string; id: string }> };
    expect(models.models.length).toBeGreaterThan(0);
    expect(models.models[0]).toMatchObject({ agent: "claude", id: expect.any(String), levels: expect.any(Array) });
    expect((await get(h, "/control/flags")).body).toMatchObject({ flags: expect.any(Array) });
    expect((await get(h, "/control/hooks")).status).toBe(404);
  });

  it("answers the cloud view and refuses an unknown cloud path", async () => {
    const h = await make();
    expect((await get(h, "/control/cloud")).body).toMatchObject({
      active: expect.any(String),
      hosted: expect.anything(),
    });
    expect((await get(h, "/control/cloud/nope")).status).toBe(404);
  });

  it("answers a chat nobody has: message, activity, transcript, changes, queue, actions", async () => {
    const h = await make();
    expect((await get(h, "/control/session/abc/message")).body).toEqual({ text: null, choices: null });
    expect((await get(h, "/control/session/abc/activity")).body).toEqual({ steps: [], total: 0 });
    expect((await get(h, "/control/session/abc/transcript")).body).toEqual({
      messages: [],
      complete: false,
      nextBefore: null,
    });
    expect((await get(h, "/control/session/abc/transcript?before=zz")).status).toBe(400);
    expect((await get(h, "/control/session/abc/changes")).status).toBe(404);
    expect((await get(h, "/control/session/abc/changes/file?path=a")).status).toBe(404);
    expect((await get(h, "/control/session/abc/subagent/12345678/activity")).status).toBe(404);
    expect((await get(h, "/control/session/abc/queue")).status).toBe(404);
    const noApp = "That chat's app isn't added to Squeak.";
    const promote = await post(h, "/control/session/abc/queue/m1/promote");
    expect(promote.status).toBe(409);
    expect(promote.body).toMatchObject({ ok: false, reason: expect.stringContaining(noApp) });
    expect((await post(h, "/control/session/abc/reply", { text: "hi" })).body).toMatchObject({
      status: "refused",
      reason: expect.stringContaining(noApp),
    });
    expect((await post(h, "/control/session/abc/stop")).body).toMatchObject({ ok: false });
    expect((await post(h, "/control/session/abc/stop-retrying")).body).toEqual({
      status: "refused",
      reason: "That chat is not repeating a failing step now.",
    });
    expect((await post(h, "/control/session/abc/project", { project: "x" })).body).toEqual({
      error: "Say which project.",
    });
    expect((await post(h, "/control/session/abc/archive", {})).body).toEqual({ error: "Say archived or not." });
    expect((await post(h, "/control/session/abc/archive", { archived: true })).body).toEqual({
      error: "That thread isn't on this Mac any more.",
    });
  });

  it("answers a reply that names a turn the chat has moved on from", async () => {
    const h = await make();
    expect((await post(h, "/control/session/abc/reply", { text: "hi", answersTurn: "turn-1" })).body).toEqual({
      status: "refused",
      reason: "That chat has moved on, so nothing was sent.",
    });
    expect((await post(h, "/control/session/abc/reply", { text: "hi", mode: "later" })).status).toBe(400);
    expect((await post(h, "/control/session/abc/reply", { text: "  " })).status).toBe(400);
  });

  it("reads the usage refresh and the Hands grants through the stubs", async () => {
    const h = await make();
    expect((await post(h, "/control/usage/claude-refresh")).body).toMatchObject({ claudeLimits: null });
    expect((await get(h, "/control/hands/grants")).body).toEqual({ outdated: true });
  });
});

describe("the settings routes", () => {
  it("reads and changes notify, send default, presets, and answers a bad request", async () => {
    const h = await make();
    expect((await get(h, "/control/notify")).body).toMatchObject({
      telegram: { muted: false },
      cliq: { muted: false },
      channels: { telegram: false, cliq: false },
      pushedToday: { telegram: 0, cliq: 0 },
    });
    expect((await post(h, "/control/notify", { x: 1 })).body).toEqual({
      error: "Not a notification setting this Mac understands.",
    });
    expect((await get(h, "/control/send-default")).body).toEqual({ mode: "steer" });
    expect((await post(h, "/control/send-default", { mode: "queue" })).body).toEqual({ mode: "queue" });
    expect((await get(h, "/control/send-default")).body).toEqual({ mode: "queue" });
    expect((await post(h, "/control/send-default", { mode: "zzz" })).body).toEqual({
      error: "Not a send setting this Mac understands.",
    });
    expect((await get(h, "/control/presets")).body).toMatchObject({ presets: { best: expect.anything() } });
    expect((await post(h, "/control/presets", { x: 1 })).body).toEqual({
      error: "Not a preset change this Mac understands.",
    });
  });

  it("switches the Claude account through the switcher and refuses a malformed request", async () => {
    const h = await make();
    expect((await get(h, "/control/claude-accounts")).body).toMatchObject({ available: true, current: "work" });
    expect((await post(h, "/control/claude-accounts", { use: "pro" })).body).toMatchObject({ current: "pro" });
    expect((await post(h, "/control/claude-accounts", { use: "zz" })).body).toEqual({
      error: "That isn't a Claude account.",
    });
    expect((await post(h, "/control/claude-accounts", {})).body).toEqual({
      error: "Not a Claude account request this Mac understands.",
    });
    expect((await post(h, "/control/claude-accounts", { use: "pro", extra: 1 })).status).toBe(400);
  });

  it("answers the Telegram avatar and Cliq handler routes with nothing set up", async () => {
    const h = await make();
    expect((await post(h, "/control/telegram/avatar", {})).body).toEqual({ error: "Telegram is not set up" });
    expect((await get(h, "/control/cliq/handlers")).body).toMatchObject({ blocks: [], relayReady: false });
  });
});

describe("the Cliq handlers routes", () => {
  it("reads and rewrites the relay only in the env file the app was given", async () => {
    const h = await make();
    const env = path.join(h.dir, ".env");
    expect((await get(h, "/control/cliq/handlers")).body).toMatchObject({ blocks: [], relayReady: false });
    const regenerated = await post(h, "/control/cliq/handlers/regenerate");
    expect(regenerated.body).toEqual({
      ok: false,
      reason: "Set SQUEAK_REMOTE_DATABASE_URL first: the relay lives in that Realtime Database.",
    });
    expect((await post(h, "/control/cliq/handlers/retry")).body).toMatchObject({ blocks: [], relayReady: false });
    expect(fs.existsSync(env) ? fs.readFileSync(env, "utf8") : "").not.toContain("SQUEAK_CLIQ_RELAY");
  });
});

describe("the Room in Cliq routes", () => {
  it("serve the guided steps, refuse a Pond that is not here, and need the token", async () => {
    const h = await make();
    const view = (await get(h, "/control/cliq/mirror")).body as { steps: Array<{ id: string; done: boolean }> };
    expect(view.steps.map((s) => s.id)).toEqual(["webhook", "participation", "connection", "handlers", "pond"]);
    expect(view.steps.every((s) => !s.done)).toBe(true);
    expect((await post(h, "/control/cliq/mirror/bind", { pondId: "nope" })).body).toMatchObject({ ok: false });
    expect((await post(h, "/control/cliq/mirror/unbind", { pondId: "nope" })).body).toEqual({
      ok: false,
      reason: "That Pond is not linked.",
    });
    expect((await post(h, "/control/cliq/mirror/check")).body).toMatchObject({ ok: false });
  });
});

describe("the sudoers rules the Mac app installs", () => {
  it("serves the lid, energy mode and fan rules for this user, with their paths", async () => {
    const h = await make();
    const user = os.userInfo().username;
    const lid = (await get(h, "/control/keep-awake/lid-rule")).body as { path: string; rule: string };
    expect(lid.path).toBe("/etc/sudoers.d/squeak");
    expect(lid.rule).toContain(`${user} ALL=(root) NOPASSWD:`);
    expect(lid.rule).toContain("/usr/bin/pmset -a disablesleep 1");
    const power = (await get(h, "/control/power/rule")).body as { path: string; rule: string };
    expect(power.path).toBe("/etc/sudoers.d/squeak-power");
    expect(power.rule).toContain("/usr/bin/pmset -a powermode 2");
    const fans = (await get(h, "/control/heat/fan-rule")).body as { path: string; rule: string; helperPath: string };
    expect(fans.path).toBe("/etc/sudoers.d/squeak-fans");
    expect(fans.helperPath).toBe("/Library/PrivilegedHelperTools/com.squeak.fans");
    expect(fans.rule).toContain("com.squeak.fans max");
  });
});

describe("the energy mode", () => {
  it("applies a known choice through the power system and refuses an unknown one", async () => {
    const h = await make();
    expect((await post(h, "/control/power", { choice: "nope" })).body).toEqual({
      error: "That energy mode isn't available.",
    });
    expect((await post(h, "/control/power", { choice: "low" })).body).toEqual({ ok: true });
    expect(mac.energySets).toEqual([1]);
    await inState(h, (state) => expect(state.power).toMatchObject({ mode: "low", ready: true }));
  });

  it("re-reads the mode on a recheck-power request", async () => {
    const h = await make();
    mac.energyMode = "high";
    expect((await post(h, "/control/keep-awake", { action: "recheck-power" })).body).toMatchObject({
      keepAwake: false,
    });
    await inState(h, (state) => expect(JSON.stringify(state)).toContain('"high"'));
  });
});

describe("the awake session", () => {
  it("starts, shows in the answer and in /state, and ends", async () => {
    const h = await make();
    const started = (await post(h, "/control/keep-awake", { action: "start", minutes: 30 })).body as {
      keepAwake: boolean;
      awake: { lid: boolean; lidStatus: string; until: string; lowPower: boolean };
    };
    expect(started.keepAwake).toBe(true);
    expect(started.awake).toMatchObject({ lid: false, lidStatus: "off", lowPower: false, until: expect.any(String) });
    expect(mac.keepAwake).toEqual([true]);
    await inState(h, (state) => expect(state.awake).toMatchObject({ lid: false }));
    expect((await post(h, "/control/keep-awake", { action: "extend", minutes: 30 })).body).toMatchObject({
      keepAwake: true,
    });
    expect((await post(h, "/control/keep-awake", { action: "end" })).body).toEqual({ keepAwake: false, awake: null });
    expect(mac.keepAwake).toEqual([true, true, false]);
    await inState(h, (state) => expect(state.awake).toBeNull());
  });

  it("refuses an extend with no session, a bad length and a request that is not an awake one", async () => {
    const h = await make();
    expect((await post(h, "/control/keep-awake", { action: "extend", minutes: 30 })).body).toEqual({
      error: "No awake session is running to add time to.",
    });
    expect((await post(h, "/control/keep-awake", { action: "start", minutes: -4 })).body).toEqual({
      error: "Not a request to change the awake session.",
    });
    expect((await post(h, "/control/keep-awake", { x: 1 })).body).toEqual({
      error: "Not a request to change the awake session.",
    });
    expect((await post(h, "/control/keep-awake", { on: true })).body).toMatchObject({ keepAwake: true });
  });

  it("ends a session started on a low battery at once, and says so in Telegram", async () => {
    mac.power = { ...mac.power, percent: 6, onBattery: true };
    const h = await make({ botToken: "123:abc", allowedChatIds: new Set([7]) });
    const started = (await post(h, "/control/keep-awake", { action: "start", minutes: 30 })).body;
    expect(started).toEqual({ keepAwake: false, awake: null });
    await inState(h, (state) => expect(state.awakeLastEnd).toMatchObject({ reason: "battery" }));
    const sent = telegramCalls.filter((entry) => entry.method === "sendMessage");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body.chat_id).toBe(7);
    expect(String(sent[0]!.body.text)).toMatch(/^Squeak let your Mac sleep again: .*\.$/);
  });

  it("asks for lid-closed to be set up first, and for an end time", async () => {
    const h = await make();
    expect((await post(h, "/control/keep-awake", { action: "start", lid: true })).body).toEqual({
      error: "A lid-closed session needs an end time.",
    });
    expect((await post(h, "/control/keep-awake", { action: "start", minutes: 30, lid: true })).body).toEqual({
      error: "Lid-closed needs setting up on the Mac first (Stay awake, in the Squeak window).",
    });
    await inState(h, (state) => expect(state.awakeLidReady).toBe(false));
  });

  it("re-checks the lid rule before a lid session, and puts the backstop in once the rule is there", async () => {
    mac.lidRule = true;
    const h = await make();
    const started = (await post(h, "/control/keep-awake", { action: "start", minutes: 30, lid: true })).body as {
      keepAwake: boolean;
      awake: { lid: boolean };
    };
    expect(started.keepAwake).toBe(true);
    expect(started.awake.lid).toBe(true);
    expect(mac.backstops).toBeGreaterThan(0);
    await inState(h, (state) => expect(state.awakeLidReady).toBe(true));
  });

  it("re-checks the lid rule on a recheck-lid request", async () => {
    const h = await make();
    mac.lidRule = true;
    await inState(h, (state) => expect(state.awakeLidReady).toBe(false));
    expect((await post(h, "/control/keep-awake", { action: "recheck-lid" })).body).toMatchObject({ keepAwake: false });
    await inState(h, (state) => expect(state.awakeLidReady).toBe(true));
    expect(mac.backstops).toBe(1);
  });
});

describe("the lid actions", () => {
  it("saves what a closed lid does, and what an open one does", async () => {
    const h = await make();
    const before = await stateOf(h);
    expect(
      (await post(h, "/control/keep-awake", { action: "lid-actions", settings: { mute: false } })).body,
    ).toMatchObject({ keepAwake: false });
    await post(h, "/control/keep-awake", { action: "lid-actions", mode: "open", settings: { screenOn: true } });
    await inState(h, (after) => {
      expect(after.awakeOpenActions).toEqual({ ...before.awakeOpenActions, screenOn: true });
      expect(after.awakeLidActions).toEqual({ ...before.awakeLidActions, mute: false });
    });
    const file = JSON.parse(fs.readFileSync(path.join(h.dir, "awake-settings.json"), "utf8")) as Record<
      string,
      unknown
    >;
    expect(JSON.stringify(file)).toContain("screenOn");
  });

  it("refuses settings that are not an object, and a mode that is neither", async () => {
    const h = await make();
    expect((await post(h, "/control/keep-awake", { action: "lid-actions" })).body).toEqual({
      error: "Expected settings.",
    });
    expect((await post(h, "/control/keep-awake", { action: "lid-actions", settings: null })).body).toEqual({
      error: "Expected settings.",
    });
    expect((await post(h, "/control/keep-awake", { action: "lid-actions", mode: "ajar", settings: {} })).body).toEqual({
      error: "Mode must be open or closed.",
    });
  });

  it("holds the display on with the open mode's screen-on while a session runs, and lets it go when it ends", async () => {
    const h = await make();
    await post(h, "/control/keep-awake", { action: "lid-actions", mode: "open", settings: { screenOn: true } });
    await post(h, "/control/keep-awake", { action: "start", minutes: 30 });
    await vi.waitFor(() => expect(mac.spawned.length).toBe(1));
    expect(mac.spawned[0]).toEqual(["/usr/bin/caffeinate", "-d", "-w", String(process.pid)]);
    await post(h, "/control/keep-awake", { action: "end" });
  });
});

describe("the heat reading", () => {
  it("reads the die and battery temperatures on a recheck-fans request and shows them in /state", async () => {
    mac.die = 71;
    mac.power = { ...mac.power, batteryTemp: 33 };
    const h = await make();
    await post(h, "/control/keep-awake", { action: "recheck-fans" });
    await inState(h, (state) => {
      expect(state.heat).toMatchObject({ level: "ok", die: 71 });
      expect(state.heat).toHaveProperty("fanControl", false);
    });
  });

  it("shows the heat the phone sees only while a session runs", async () => {
    const h = await make();
    await post(h, "/control/keep-awake", { action: "start", minutes: 30 });
    await post(h, "/control/keep-awake", { action: "recheck-fans" });
    await inState(h, (state) => expect(state.awake).not.toBeNull());
    await inState(h, (state) => expect(state.heat).toMatchObject({ die: 50 }));
  });
});

describe("the hotspot failover", () => {
  it("refuses a request it does not understand and answers a valid one with its state", async () => {
    const h = await make();
    expect((await post(h, "/control/hotspot", { x: 1 })).body).toEqual({
      error: "Not a hotspot request this Mac understands.",
    });
    const configured = (
      await post(h, "/control/hotspot", {
        action: "configure",
        enabled: true,
        ssid: "Phone",
        password: "hunter2hunter2",
      })
    ).body as { hotspot: { enabled: boolean; ssid: string } };
    expect(configured.hotspot).toMatchObject({ enabled: true, ssid: "Phone" });
    await inState(h, (state) => expect(state.hotspot).toMatchObject({ enabled: true, ssid: "Phone" }));
    const left = await post(h, "/control/hotspot", { action: "clear" });
    expect(left.status).toBe(200);
    await inState(h, (state) => expect(state.hotspot).toMatchObject({ enabled: false }));
  });
});
