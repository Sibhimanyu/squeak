import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeRtdb } from "../remote/fake-rtdb.js";
import { RtdbRest } from "../remote/rtdb-rest.js";
import { generateChannel } from "../remote/remote-crypto.js";
import {
  GatewayUpdater,
  cleanVersion,
  isNewer,
  LATEST_CONFIG_URL,
  parseConfigVersion,
  ALREADY_REASON,
  CORE_INSTALL_URL,
  CORE_STATES_URL,
  LOCAL_REASON,
  notSeenReason,
  PERMISSION_REASON,
  pickUpdateEntity,
  SUPERVISOR_INFO_URL,
  SUPERVISOR_RELOAD_URL,
  type FetchLike,
} from "./gateway-update.js";
import { panelState } from "./gateway-panel.js";
import { gatewayStatusNow } from "./gateway-pairing.js";
import { VoiceGateway } from "./gateway.js";
import { readGatewayStatus, sealGatewayStatus } from "./gateway-status-protocol.js";
import { OLD_GATEWAY, RelayLine } from "./relay-line.js";
import {
  newCallId,
  readGatewayCommand,
  readResult,
  requestPath,
  sealBody,
  sealGatewayCommand,
  sealPinControl,
  sealResult,
  type GatewayCommandRequest,
} from "./relay-protocol.js";

const TOKEN = "CANARY-supervisor-token-9f3a";
const config = (version: string) => `name: Squeak Voice\nversion: "${version}"\nslug: squeak_voice\n`;

type Reply = number | Error | { status: number; body: string };

/** A fetch that answers the config look and the Supervisor/Core calls as told, and records every call. */
function fakeFetch(options: {
  latest?: string | Error | { status: number; body?: string };
  reload?: Reply;
  /** The version the Supervisor says is installed; default 0.10.0. */
  running?: string;
  info?: Reply | { available?: boolean; slug?: string; latest?: string };
  states?: Reply | unknown[];
  install?: Reply;
}) {
  const calls: Array<{
    url: string;
    method: string | undefined;
    headers: Record<string, string> | undefined;
    body?: string | undefined;
  }> = [];
  const running = options.running ?? "0.10.0";
  const answer = (reply: Reply) => {
    if (reply instanceof Error) throw reply;
    const status = typeof reply === "number" ? reply : reply.status;
    const body = typeof reply === "number" ? `body ${TOKEN}` : reply.body;
    return { ok: status >= 200 && status < 300, status, text: async () => body };
  };
  const fetchFn: FetchLike = async (url, init) => {
    calls.push({ url, method: init?.method, headers: init?.headers, body: init?.body });
    if (url === LATEST_CONFIG_URL) {
      const latest = options.latest;
      if (latest instanceof Error) throw latest;
      if (typeof latest === "object") return { ok: false, status: latest.status, text: async () => latest.body ?? "" };
      return { ok: true, status: 200, text: async () => config(latest ?? "0.10.1") };
    }
    if (url === SUPERVISOR_RELOAD_URL) return answer(options.reload ?? 200);
    if (url === SUPERVISOR_INFO_URL) {
      const info = options.info;
      if (typeof info === "number" || info instanceof Error || (info && "status" in info)) return answer(info);
      const data = {
        slug: info?.slug ?? "abc_squeak_voice",
        name: "Squeak Voice",
        version: running,
        version_latest: info?.latest ?? "0.10.1",
        update_available: info?.available ?? true,
      };
      return answer({ status: 200, body: JSON.stringify({ result: "ok", data }) });
    }
    if (url === CORE_STATES_URL) {
      const states = options.states;
      if (typeof states === "number" || states instanceof Error || (states && !Array.isArray(states)))
        return answer(states as Reply);
      return answer({
        status: 200,
        body: JSON.stringify(
          states ?? [
            { entity_id: "update.other_update", attributes: { title: "Other", installed_version: "1.0.0" } },
            {
              entity_id: "update.squeak_voice_update",
              attributes: {
                title: "Squeak Voice",
                installed_version: running,
                entity_picture: "/api/hassio/addons/abc_squeak_voice/icon",
              },
            },
          ],
        ),
      });
    }
    if (url === CORE_INSTALL_URL) return answer(options.install ?? 200);
    throw new Error(`unexpected fetch ${url}`);
  };
  return { fetchFn, calls };
}

describe("version helpers", () => {
  it("compares x.y.z numerically and strictly", () => {
    expect(isNewer("0.10.1", "0.10.0")).toBe(true);
    expect(isNewer("0.10.0", "0.9.5")).toBe(true);
    expect(isNewer("1.0.0", "0.99.99")).toBe(true);
    expect(isNewer("0.10.0", "0.10.0")).toBe(false);
    expect(isNewer("0.9.9", "0.10.0")).toBe(false);
    for (const bad of ["", "unknown", "1.2", "1.2.3.4", "1.2.3-beta", "v1.2.3", "1.2.x", " 1.2.3", "1.2.3\n"]) {
      expect(isNewer(bad, "0.0.1")).toBe(false);
      expect(isNewer("9.9.9", bad)).toBe(false);
      expect(cleanVersion(bad)).toBeNull();
    }
    expect(isNewer(null, "1.0.0")).toBe(false);
    expect(isNewer("1.0.1", undefined)).toBe(false);
  });

  it("reads only a quoted version: line", () => {
    expect(parseConfigVersion(config("0.10.1"))).toBe("0.10.1");
    expect(parseConfigVersion("version: 0.10.1\n")).toBeNull();
    expect(parseConfigVersion('version: "latest"\n')).toBeNull();
    expect(parseConfigVersion('  version: "1.2.3"\n')).toBeNull();
    expect(parseConfigVersion("")).toBeNull();
  });
});

describe("GatewayUpdater.look", () => {
  it("keeps the last good answer when a look fails or is garbage", async () => {
    const good = fakeFetch({ latest: "0.10.1" });
    const updater = new GatewayUpdater({ version: "0.10.0", fetch: good.fetchFn });
    expect(await updater.look()).toBe("0.10.1");
    for (const latest of [new Error("offline"), { status: 500 }, "garbage"] as const) {
      const next = new GatewayUpdater({ version: "0.10.0", fetch: fakeFetch({ latest }).fetchFn });
      expect(await next.look()).toBeNull();
    }
    const flaky = fakeFetch({ latest: new Error("offline") });
    (updater as unknown as { fetchFn: FetchLike }).fetchFn = flaky.fetchFn;
    expect(await updater.look()).toBe("0.10.1");
    expect(good.calls.map((c) => c.url)).toEqual([LATEST_CONFIG_URL]);
    expect(good.calls[0]?.headers).toBeUndefined();
  });

  it("never sends the token to the version look", async () => {
    const f = fakeFetch({});
    await new GatewayUpdater({ version: "0.10.0", fetch: f.fetchFn, token: TOKEN }).look();
    expect(JSON.stringify(f.calls)).not.toContain(TOKEN);
  });
});

describe("GatewayUpdater.update", () => {
  async function ready(version: string, options: Parameters<typeof fakeFetch>[0] = {}, token: string | null = TOKEN) {
    const f = fakeFetch({ running: version, ...options });
    const updater = new GatewayUpdater({ version, fetch: f.fetchFn, token: token ?? undefined });
    return { updater, calls: f.calls };
  }
  const urls = (calls: Array<{ url: string }>) => calls.map((c) => c.url);

  it("reloads the store, reads its own info, then asks Core to install: in that order, after `started`", async () => {
    const { updater, calls } = await ready("0.10.0", { latest: "0.10.1" });
    const order: string[] = [];
    const inner = (updater as unknown as { fetchFn: FetchLike }).fetchFn;
    (updater as unknown as { fetchFn: FetchLike }).fetchFn = async (url, init) => {
      if (url === CORE_INSTALL_URL) order.push("install");
      return inner(url, init);
    };
    expect(await updater.update(() => void order.push("started"))).toEqual({ ok: true });
    expect(order).toEqual(["started", "install"]);
    expect(urls(calls)).toEqual([
      SUPERVISOR_RELOAD_URL,
      LATEST_CONFIG_URL,
      SUPERVISOR_INFO_URL,
      CORE_STATES_URL,
      CORE_INSTALL_URL,
    ]);
    const post = calls.find((c) => c.url === CORE_INSTALL_URL)!;
    expect(post.method).toBe("POST");
    expect(post.headers?.authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(post.body ?? "{}")).toEqual({ entity_id: "update.squeak_voice_update" });
    expect(calls.find((c) => c.url === SUPERVISOR_RELOAD_URL)?.method).toBe("POST");
    expect(JSON.stringify(calls)).not.toContain("self/update");
    expect(SUPERVISOR_INFO_URL).toBe("http://supervisor/addons/self/info");
    expect(CORE_INSTALL_URL).toBe("http://supervisor/core/api/services/update/install");
    // The token goes only to the Supervisor, never to the version look.
    expect(calls.find((c) => c.url === LATEST_CONFIG_URL)?.headers).toBeUndefined();
  });

  it("Home Assistant's own word decides: update_available true installs even when the repo look is stale", async () => {
    const { updater, calls } = await ready("0.10.0", { latest: "0.10.0", info: { available: true } });
    expect(await updater.update(vi.fn())).toEqual({ ok: true });
    expect(urls(calls)).toContain(CORE_INSTALL_URL);
  });

  it("says already newest when neither Home Assistant nor the repo has more", async () => {
    for (const running of ["0.10.0", "0.10.2"]) {
      const { updater, calls } = await ready(running, { latest: "0.10.1", info: { available: false } });
      const started = vi.fn();
      const outcome = await updater.update(started);
      if (running === "0.10.2") expect(outcome).toEqual({ ok: false, reason: ALREADY_REASON });
      else expect(outcome).toEqual({ ok: false, reason: notSeenReason("0.10.1") });
      expect(started).not.toHaveBeenCalled();
      expect(urls(calls)).not.toContain(CORE_INSTALL_URL);
    }
    expect(ALREADY_REASON).toMatch(/Check for updates/);
    expect(ALREADY_REASON.length).toBeLessThanOrEqual(200);
  });

  it("says Home Assistant has not seen the new version yet, naming it and how to reload the list", async () => {
    const { updater } = await ready("0.11.1", { latest: "0.11.2", info: { available: false, latest: "0.11.1" } });
    const outcome = await updater.update(vi.fn());
    expect(outcome).toEqual({ ok: false, reason: notSeenReason("0.11.2") });
    expect(notSeenReason("0.11.2")).toMatch(/0\.11\.2.*Check for updates.*Check again/);
    expect(notSeenReason("0.11.2").length).toBeLessThanOrEqual(200);
  });

  it("explains a local add-on that has nothing newer", async () => {
    const { updater } = await ready("0.10.0", {
      latest: "0.10.0",
      info: { available: false, slug: "local_squeak_voice" },
    });
    expect(await updater.update(vi.fn())).toEqual({ ok: false, reason: LOCAL_REASON });
    expect(LOCAL_REASON.length).toBeLessThanOrEqual(200);
  });

  it("a blind look and an unreadable info change nothing", async () => {
    const blind = await ready("0.10.0", { latest: new Error("offline"), info: 500 });
    const started = vi.fn();
    expect((await blind.updater.update(started)).ok).toBe(false);
    expect(started).not.toHaveBeenCalled();
    expect(urls(blind.calls)).not.toContain(CORE_INSTALL_URL);
    const garbage = await ready("0.10.0", { latest: "latest", info: { status: 200, body: "{oops" } });
    expect((await garbage.updater.update(vi.fn())).ok).toBe(false);
  });

  it("still updates when the reload fails (a note says so), but a 403 reload is told to the Mac log only", async () => {
    for (const reload of [500, new Error("down"), 403] as const) {
      const { updater, calls } = await ready("0.10.0", { reload });
      const notes: string[] = [];
      expect(await updater.update(vi.fn(), (t) => notes.push(t))).toEqual({ ok: true });
      expect(urls(calls)).toContain(CORE_INSTALL_URL);
      expect(notes).toHaveLength(1);
      expect(JSON.stringify(notes)).not.toContain(TOKEN);
    }
  });

  it("treats a dropped or timed-out install as the update stopping this process: ok, with a note", async () => {
    for (const install of [new Error("socket hang up"), new Error("aborted")]) {
      const { updater } = await ready("0.10.0", { install });
      const notes: string[] = [];
      const started = vi.fn();
      expect(await updater.update(started, (t) => notes.push(t))).toEqual({ ok: true });
      expect(started).toHaveBeenCalledTimes(1);
      expect(notes.at(-1)).toMatch(/probably being updated/);
    }
    vi.useFakeTimers();
    try {
      const f = fakeFetch({});
      const updater = new GatewayUpdater({
        version: "0.10.0",
        token: TOKEN,
        fetch: (url, init) =>
          url === CORE_INSTALL_URL
            ? new Promise((_resolve, reject) =>
                init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
              )
            : f.fetchFn(url, init),
      });
      const run = updater.update(vi.fn());
      await vi.advanceTimersByTimeAsync(95_000);
      expect(await run).toEqual({ ok: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([401, 403])(
    "a %i from Core or the Supervisor is the permission sentence, with no token or body",
    async (status) => {
      for (const options of [{ install: status }, { states: status }, { info: status }] as const) {
        const { updater } = await ready("0.10.0", options);
        const outcome = await updater.update(vi.fn());
        expect(outcome).toEqual({ ok: false, reason: PERMISSION_REASON });
        expect(JSON.stringify(outcome)).not.toContain(TOKEN);
      }
      expect(PERMISSION_REASON.length).toBeLessThanOrEqual(200);
    },
  );

  it("a Core error is a plain sentence; a missing update entity is told", async () => {
    const failed = await ready("0.10.0", { install: 500 });
    const outcome = await failed.updater.update(vi.fn());
    expect(outcome).toMatchObject({ ok: false, reason: expect.stringContaining("could not update the add-on") });
    expect(JSON.stringify(outcome)).not.toContain("body");
    const none = await ready("0.10.0", { states: [{ entity_id: "update.other", attributes: { title: "Other" } }] });
    const started = vi.fn();
    expect(await none.updater.update(started)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("no update entry"),
    });
    expect(started).not.toHaveBeenCalled();
  });

  it("picks the update entity by the add-on's icon path, else its title, and only for the installed version", () => {
    const info = { slug: "abc_squeak_voice", name: "Squeak Voice", version: "0.11.1" };
    const state = (id: string, attributes: Record<string, unknown>) => ({ entity_id: id, attributes });
    expect(
      pickUpdateEntity(
        [
          state("update.by_title", { title: "Squeak Voice", installed_version: "0.11.1" }),
          state("update.by_icon", {
            entity_picture: "/api/hassio/addons/abc_squeak_voice/icon",
            installed_version: "0.11.1",
          }),
        ],
        info,
      ),
    ).toBe("update.by_icon");
    expect(pickUpdateEntity([state("update.by_title", { title: "Squeak Voice" })], info)).toBe("update.by_title");
    expect(
      pickUpdateEntity([state("update.old", { title: "Squeak Voice", installed_version: "0.9.0" })], info),
    ).toBeNull();
    expect(pickUpdateEntity([state("light.squeak", { title: "Squeak Voice" })], info)).toBeNull();
    expect(pickUpdateEntity([state("update.x; drop", { title: "Squeak Voice" })], info)).toBeNull();
    expect(pickUpdateEntity("nope", info)).toBeNull();
  });

  it("refuses without a token, before replying or calling anything", async () => {
    for (const token of [null, ""]) {
      const { updater, calls } = await ready("0.10.0", {}, token);
      const started = vi.fn();
      expect(await updater.update(started)).toEqual({
        ok: false,
        reason: "This add-on can't reach Home Assistant's update service. Update it in Home Assistant.",
      });
      expect(started).not.toHaveBeenCalled();
      expect(calls).toHaveLength(0);
    }
  });

  it("does not run two updates at once", async () => {
    const { updater } = await ready("0.10.0", {});
    let release: () => void = () => undefined;
    let entered = false;
    const first = updater.update(
      () =>
        new Promise<void>((resolve) => {
          entered = true;
          release = resolve;
        }),
    );
    expect(await updater.update(vi.fn())).toEqual({ ok: false, reason: "The update is already under way." });
    await vi.waitFor(() => expect(entered).toBe(true));
    release();
    expect(await first).toEqual({ ok: true });
  });
});

describe("gwcmd protocol", () => {
  const { key } = generateChannel();
  const now = 1_800_000_000_000;
  const request = (extra: Record<string, unknown> = {}, id = "abc"): GatewayCommandRequest =>
    ({
      v: 1,
      id,
      at: now,
      expiresAt: now + 25_000,
      kind: "gwcmd",
      action: "update",
      ...extra,
    }) as GatewayCommandRequest;

  it("round-trips and keeps the words out of the clear", () => {
    const doc = sealGatewayCommand(key, request());
    expect(JSON.stringify(doc)).not.toContain("update");
    expect(readGatewayCommand(key, "abc", doc, now)).toEqual({ ok: true, request: request() });
  });

  it("refuses another key, id, direction, extra keys, other actions, expiry and non-gwcmd bodies", () => {
    const doc = sealGatewayCommand(key, request());
    expect(readGatewayCommand(generateChannel().key, "abc", doc, now).ok).toBe(false);
    expect(readGatewayCommand(key, "other", doc, now).ok).toBe(false);
    const asResult = sealBody(key, "res", "abc", request(), now);
    expect(readGatewayCommand(key, "abc", asResult, now).ok).toBe(false);
    for (const bad of [
      request({ extra: 1 }),
      request({ action: "restart" }),
      request({ action: "" }),
      request({ action: undefined }),
      request({ kind: "pinctl" }),
      request({ v: 2 }),
      request({}, "different"),
    ]) {
      expect(readGatewayCommand(key, "abc", sealBody(key, "req", "abc", bad, now), now).ok).toBe(false);
    }
    const noAction: Record<string, unknown> = { ...request() };
    delete noAction.action;
    expect(readGatewayCommand(key, "abc", sealBody(key, "req", "abc", noAction, now), now).ok).toBe(false);
    expect(readGatewayCommand(key, "abc", doc, now + 60 * 60_000)).toEqual({ ok: false, reason: "expired" });
    expect(
      readGatewayCommand(key, "abc", sealBody(key, "req", "abc", request({ at: now + 10 * 60_000 }), now), now).ok,
    ).toBe(false);
    // A pin control is not a gateway command, and the other way round.
    const pinctl = sealPinControl(key, {
      v: 1,
      id: "abc",
      at: now,
      expiresAt: now + 1000,
      kind: "pinctl",
      action: "status",
    });
    expect(readGatewayCommand(key, "abc", pinctl, now).ok).toBe(false);
  });

  it("reads a gwcmd result and clips the reason", () => {
    const seal = (body: Record<string, unknown>) =>
      sealBody(key, "res", "abc", { v: 1, id: "abc", at: now, ...body }, now);
    expect(readResult(key, "abc", seal({ status: "gwcmd", ok: true }), [])).toEqual({ status: "gwcmd", ok: true });
    const long = readResult(key, "abc", seal({ status: "gwcmd", ok: false, reason: "x".repeat(500) }), []);
    expect(long).toEqual({ status: "gwcmd", ok: false, reason: "x".repeat(200) });
    expect(readResult(key, "abc", seal({ status: "gwcmd", ok: false }), [])).toBeNull();
    expect(readResult(key, "abc", seal({ status: "gwcmd" }), [])).toBeNull();
    expect(sealResult(key, { v: 1, id: "abc", at: now, status: "gwcmd", ok: true })).toHaveProperty("box");
  });
});

describe("latestVersion in the status and the panel", () => {
  const { key } = generateChannel();
  const sources = (latest?: string | null) => ({
    version: "0.10.0",
    registration: () => ({ registered: true }),
    pin: () => "set" as const,
    ...(latest !== undefined ? { latestVersion: () => latest } : {}),
  });

  it("is reported only when it is a plain version, and read back strictly", () => {
    expect(gatewayStatusNow(sources("0.10.1"), 5)).toMatchObject({ latestVersion: "0.10.1" });
    expect(gatewayStatusNow(sources(null), 5)).not.toHaveProperty("latestVersion");
    expect(gatewayStatusNow(sources("junk"), 5)).not.toHaveProperty("latestVersion");
    expect(gatewayStatusNow(sources(), 5)).not.toHaveProperty("latestVersion");
    const now = 1_000_000;
    const read = (latestVersion: unknown) =>
      readGatewayStatus(
        key,
        sealBody(key, "res", "gwstatus", { ...gatewayStatusNow(sources(), now), latestVersion }, now),
        now,
      );
    expect(read("0.10.1")?.latestVersion).toBe("0.10.1");
    expect(read("0.10.1; rm -rf")).not.toHaveProperty("latestVersion");
    expect(read(5)).not.toHaveProperty("latestVersion");
    const doc = sealGatewayStatus(key, gatewayStatusNow(sources("0.10.2"), now));
    expect(readGatewayStatus(key, doc, now)?.latestVersion).toBe("0.10.2");
  });

  it("the panel says an update is available only when newer, and carries no token", () => {
    const panel = (latest: string | null) =>
      panelState({
        version: "0.10.0",
        latestVersion: () => latest,
        paired: () => true,
        code: () => null,
        registration: () => ({ registered: true }),
        pin: () => "set",
        log: () => [],
      });
    expect(panel("0.10.1").updateAvailable).toBe("0.10.1");
    expect(panel("0.10.0")).not.toHaveProperty("updateAvailable");
    expect(panel("0.9.0")).not.toHaveProperty("updateAvailable");
    expect(panel(null)).not.toHaveProperty("updateAvailable");
    expect(JSON.stringify(panel("0.10.1"))).not.toContain(TOKEN);
  });
});

describe("the Mac asking the add-on to update, through the relay", () => {
  let db: FakeRtdb;
  let store: RtdbRest;
  const { channelId: channel, key } = generateChannel();
  let gateway: VoiceGateway | null = null;
  const events: string[] = [];

  beforeEach(async () => {
    db = new FakeRtdb();
    store = new RtdbRest(await db.start());
    events.length = 0;
  });
  afterEach(async () => {
    gateway?.stop();
    gateway = null;
    await db.stop();
  });

  async function start(updater: GatewayUpdater | null | undefined) {
    gateway = new VoiceGateway({
      store,
      channel,
      key,
      callee: "101",
      pin: () => null,
      line: { call: async () => ({ status: "unanswered" }) },
      ...(updater !== undefined ? { updater } : {}),
      onEvent: (_level, text) => void events.push(text),
    });
    gateway.start();
    return new RelayLine({ store, channel, key });
  }

  async function updaterFor(version: string, latest: string, install: number | Error, token = TOKEN) {
    const f = fakeFetch({ latest, running: version, install, info: { available: isNewer(latest, version) } });
    const updater = new GatewayUpdater({ version, fetch: f.fetchFn, token });
    await updater.look();
    return { updater, calls: f.calls };
  }

  it("writes the reply BEFORE it asks the Supervisor, and the event log names the version", async () => {
    const f = fakeFetch({ latest: "0.10.1", install: 200 });
    let replyWrittenWhenSupervisorCalled = false;
    const updater = new GatewayUpdater({
      version: "0.10.0",
      token: TOKEN,
      fetch: async (url, init) => {
        if (url === CORE_INSTALL_URL) {
          // The update kills the add-on here: by now the answer must already be in the database.
          const results = await store.list(`channels/${channel}/voiceresult`);
          replyWrittenWhenSupervisorCalled = results.some(({ doc }) => doc.box !== undefined);
        }
        return f.fetchFn(url, init);
      },
    });
    await updater.look();
    const line = await start(updater);
    expect(await line.gatewayCommand("update")).toEqual({ ok: true });
    expect(replyWrittenWhenSupervisorCalled).toBe(true);
    expect(events).toEqual(["Update to 0.10.1 requested from the Mac"]);
    expect(JSON.stringify(events)).not.toContain(TOKEN);
  });

  it("refuses an update when already newest, without a token, or when Home Assistant refuses first", async () => {
    const same = await updaterFor("0.10.1", "0.10.1", 200);
    expect(await (await start(same.updater)).gatewayCommand("update")).toEqual({
      ok: false,
      reason: ALREADY_REASON,
    });
    expect(same.calls.some((c) => c.url === CORE_INSTALL_URL)).toBe(false);
    expect(events).toEqual([`Update refused: ${ALREADY_REASON}`]);
  });

  it("with no token the reply is the plain refusal", async () => {
    const f = fakeFetch({ latest: "0.10.1" });
    const updater = new GatewayUpdater({ version: "0.10.0", fetch: f.fetchFn });
    await updater.look();
    const line = await start(updater);
    expect(await line.gatewayCommand("update")).toEqual({
      ok: false,
      reason: "This add-on can't reach Home Assistant's update service. Update it in Home Assistant.",
    });
  });

  it("a Supervisor refusal after the reply is only noted in the event log", async () => {
    const t = await updaterFor("0.10.0", "0.10.1", 403);
    const line = await start(t.updater);
    expect(await line.gatewayCommand("update")).toEqual({ ok: true });
    await vi.waitFor(() =>
      expect(events.some((e) => e.startsWith("Update refused: Home Assistant did not let"))).toBe(true),
    );
    expect(JSON.stringify(events)).not.toContain(TOKEN);
  });

  it("an add-on with no updater refuses, and one that never answers is reported as too old", async () => {
    const line = await start(null);
    expect(await line.gatewayCommand("update")).toEqual({
      ok: false,
      reason: "This add-on cannot update itself from an app.",
    });
    gateway?.stop();
    gateway = null;
    // Nothing answers: an add-on from before gwcmd.
    let clock = 1_800_000_000_000;
    const silent = {
      set: async () => undefined,
      get: async () => null,
      delete: async () => undefined,
      watch: (_path: string, onChange: () => void) => {
        const timer = setTimeout(() => {
          clock += 60_000;
          onChange();
        }, 5);
        return () => clearTimeout(timer);
      },
    } as unknown as ConstructorParameters<typeof RelayLine>[0]["store"];
    const quiet = new RelayLine({ store: silent, channel, key, now: () => clock });
    expect(await quiet.gatewayCommand("update")).toEqual({ ok: false, reason: OLD_GATEWAY });
  });

  it("drops a gwcmd with extra keys, a bad action, a stale time or the wrong key, and never calls the Supervisor", async () => {
    const t = await updaterFor("0.10.0", "0.10.1", 200);
    await start(t.updater);
    const at = Date.now();
    const other = generateChannel().key;
    const send = async (box: unknown, signKey = key) => {
      const id = newCallId();
      await store.set(requestPath(channel, id), sealBody(signKey, "req", id, { id, ...(box as object) }, at));
      return id;
    };
    const base = { v: 1, at, expiresAt: at + 25_000, kind: "gwcmd", action: "update" };
    await send({ ...base, extra: true });
    await send({ ...base, action: "restart" });
    await send({ ...base, expiresAt: at - 1000 });
    await send(base, other);
    await gateway!.pass();
    expect(t.calls.some((c) => c.url === CORE_INSTALL_URL)).toBe(false);
    expect(events).toEqual([]);
  });

  it("a second copy of the same command id does not update twice", async () => {
    const t = await updaterFor("0.10.0", "0.10.1", 200);
    await start(t.updater);
    const id = newCallId();
    const at = Date.now();
    const doc = sealGatewayCommand(key, { v: 1, id, at, expiresAt: at + 25_000, kind: "gwcmd", action: "update" });
    await store.set(requestPath(channel, id), doc);
    await gateway!.pass();
    await store.set(requestPath(channel, id), doc);
    await gateway!.pass();
    expect(t.calls.filter((c) => c.url === CORE_INSTALL_URL)).toHaveLength(1);
  });

  it("the token appears in no database document", async () => {
    const t = await updaterFor("0.10.0", "0.10.1", 200);
    const line = await start(t.updater);
    await line.gatewayCommand("update");
    await gateway!.pass();
    const docs = [
      ...(await store.list(`channels/${channel}/voiceresult`)),
      ...(await store.list(`channels/${channel}/voice`)),
    ];
    expect(JSON.stringify(docs)).not.toContain(TOKEN);
  });
});

describe("reloading Home Assistant's store", () => {
  const make = (reload: number | Error, token: string | null = TOKEN) => {
    const f = fakeFetch({ latest: "0.11.1", reload });
    return {
      updater: new GatewayUpdater({ version: "0.11.0", fetch: f.fetchFn, token: token ?? undefined }),
      calls: f.calls,
    };
  };

  it("posts to the fixed address with the bearer token and answers ok", async () => {
    const { updater, calls } = make(200);
    expect(await updater.reloadStore()).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: "http://supervisor/store/reload", method: "POST" });
    expect(calls[0]?.headers?.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("explains 401, 500, an unreachable Supervisor and a missing token, never with the token", async () => {
    const answers = [
      await make(401).updater.reloadStore(),
      await make(500).updater.reloadStore(),
      await make(new Error(`down ${TOKEN}`)).updater.reloadStore(),
      await make(200, null).updater.reloadStore(),
    ];
    for (const a of answers) expect(a.ok).toBe(false);
    expect(JSON.stringify(answers)).not.toContain(TOKEN);
    expect(answers[0]).toMatchObject({ reason: PERMISSION_REASON });
    const none = make(200, null);
    await none.updater.reloadStore();
    expect(none.calls).toHaveLength(0);
  });
});

describe("the 'check' command", () => {
  const { key, channelId: channel } = generateChannel();
  const now = 1_800_000_000_000;
  let db: FakeRtdb;
  let store: RtdbRest;
  let gateway: VoiceGateway | null = null;
  beforeEach(async () => {
    db = new FakeRtdb();
    store = new RtdbRest(await db.start());
  });
  afterEach(async () => {
    gateway?.stop();
    gateway = null;
    await db.stop();
  });

  it("is a valid action; other actions stay refused", () => {
    const body = { v: 1, id: "a", at: now, expiresAt: now + 1000, kind: "gwcmd" };
    const doc = (action: string) => sealBody(key, "req", "a", { ...body, action }, now);
    expect(readGatewayCommand(key, "a", doc("check"), now)).toMatchObject({ ok: true, request: { action: "check" } });
    expect(readGatewayCommand(key, "a", doc("Check"), now).ok).toBe(false);
    expect(readGatewayCommand(key, "a", doc("reload"), now).ok).toBe(false);
    expect(sealGatewayCommand(key, { ...body, action: "check" } as GatewayCommandRequest)).toHaveProperty("box");
  });

  it("reloads, looks, publishes the status and replies ok, with a note and no token anywhere", async () => {
    const f = fakeFetch({ latest: "0.11.1", reload: 200 });
    const updater = new GatewayUpdater({ version: "0.11.0", fetch: f.fetchFn, token: TOKEN });
    const events: string[] = [];
    const publish = vi.fn(() => {
      // The look has happened by the time the status goes out.
      expect(updater.latest()).toBe("0.11.1");
    });
    gateway = new VoiceGateway({
      store,
      channel,
      key,
      callee: "101",
      pin: () => null,
      line: { call: async () => ({ status: "unanswered" }) },
      updater,
      publishStatus: publish,
      onEvent: (_l, t) => void events.push(t),
    });
    gateway.start();
    const line = new RelayLine({ store, channel, key });
    expect(await line.gatewayCommand("check", 5000)).toEqual({ ok: true });
    expect(publish).toHaveBeenCalledTimes(1);
    expect(f.calls.map((c) => c.url)).toEqual([SUPERVISOR_RELOAD_URL, LATEST_CONFIG_URL]);
    expect(events).toEqual(["Looked for a newer version at the Mac's request"]);
    expect(JSON.stringify(events)).not.toContain(TOKEN);
    const results = await store.list(`channels/${channel}/voiceresult`);
    expect(JSON.stringify(results)).not.toContain(TOKEN);
  });

  it("an add-on that is silent reads as too old", async () => {
    let clock = now;
    const silent = {
      set: async () => undefined,
      get: async () => null,
      delete: async () => undefined,
      watch: (_path: string, onChange: () => void) => {
        const timer = setTimeout(() => {
          clock += 60_000;
          onChange();
        }, 5);
        return () => clearTimeout(timer);
      },
    } as unknown as ConstructorParameters<typeof RelayLine>[0]["store"];
    const quiet = new RelayLine({ store: silent, channel, key, now: () => clock });
    expect(await quiet.gatewayCommand("check", 50)).toEqual({ ok: false, reason: OLD_GATEWAY });
  });
});
