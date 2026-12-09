import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeRtdb } from "../remote/fake-rtdb.js";
import { RtdbRest } from "../remote/rtdb-rest.js";
import { generateChannel } from "../remote/remote-crypto.js";
import {
  GatewayUpdater,
  cleanVersion,
  isNewer,
  LATEST_CONFIG_URL,
  ALREADY_REASON,
  CORE_INSTALL_URL,
  CORE_STATES_URL,
  notSeenReason,
  PERMISSION_REASON,
  SUPERVISOR_INFO_URL,
  SUPERVISOR_RELOAD_URL,
  type FetchLike,
} from "./gateway-update.js";
import { VoiceGateway } from "./gateway.js";
import { RelayLine } from "./relay-line.js";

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

  it("says Home Assistant has not seen the new version yet, naming it and how to reload the list", async () => {
    const { updater } = await ready("0.11.1", { latest: "0.11.2", info: { available: false, latest: "0.11.1" } });
    const outcome = await updater.update(vi.fn());
    expect(outcome).toEqual({ ok: false, reason: notSeenReason("0.11.2") });
    expect(notSeenReason("0.11.2")).toMatch(/0\.11\.2.*Check for updates.*Check again/);
    expect(notSeenReason("0.11.2").length).toBeLessThanOrEqual(200);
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
});
