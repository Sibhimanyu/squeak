import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  HOTSPOT_FAILURES_TO_SWITCH,
  HOTSPOT_MANUAL_QUIET_MS,
  HOTSPOT_RETRY_BACKOFF_MS,
  HotspotFailover,
  probeInternet,
  type HotspotSystem,
} from "./hotspot.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** A Mac whose network the test drives: on home Wi-Fi until it joins the hotspot. */
function fakeMac(options: { joinWorks?: boolean; online?: boolean } = {}) {
  let address = "192.168.1.20";
  let online = options.online ?? true;
  let joinWorks = options.joinWorks !== false;
  let password: string | null = null;
  const calls: string[] = [];
  const system: HotspotSystem = {
    wifiDevice: async () => "en0",
    address: async () => address,
    online: async () => online,
    join: async (_device, ssid, pw) => {
      calls.push(`join ${ssid} ${pw}`);
      if (!joinWorks) return "is Personal Hotspot on? Open Personal Hotspot on the iPhone.";
      address = "172.20.10.3";
      online = true;
      return null;
    },
    prepare: async () => {
      calls.push("prepare");
    },
    cycle: async () => {
      calls.push("cycle");
      address = "192.168.1.20";
    },
    readPassword: async () => password,
    storePassword: async (pw) => {
      password = pw;
    },
    deletePassword: async () => {
      calls.push("deletePassword");
      password = null;
    },
  };
  return {
    system,
    calls,
    setOnline: (value: boolean) => {
      online = value;
    },
    setJoinWorks: (value: boolean) => {
      joinWorks = value;
    },
  };
}

function failover(mac: ReturnType<typeof fakeMac>, wanted = true, now = () => 1_000_000) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hotspot-"));
  dirs.push(dir);
  const notify = vi.fn();
  const onChange = vi.fn();
  const hotspot = new HotspotFailover({
    settingsPath: path.join(dir, "hotspot.json"),
    system: mac.system,
    wanted: () => wanted,
    notify,
    onChange,
    now,
    sleep: async () => undefined,
  });
  return { hotspot, notify, onChange, dir };
}

describe("HotspotFailover", () => {
  it("keeps the name in its file and the password only in the Keychain", async () => {
    const mac = fakeMac();
    const { hotspot, dir } = failover(mac);
    await hotspot.start();
    hotspot.stop();
    expect(hotspot.state.configured).toBe(false);
    const result = await hotspot.apply({
      action: "configure",
      ssid: "Sibhi's iPhone",
      password: "secret-pass",
      enabled: true,
    });
    expect(result).toMatchObject({ ok: true, state: { configured: true, ssid: "Sibhi's iPhone", enabled: true } });
    const file = fs.readFileSync(path.join(dir, "hotspot.json"), "utf8");
    expect(file).not.toContain("secret-pass");
    expect(JSON.parse(file)).toEqual({ enabled: true, ssid: "Sibhi's iPhone" });
    // Location Services is asked for now, while someone is at the Mac.
    expect(mac.calls).toEqual(["prepare"]);
  });

  it("joins the hotspot after a minute without internet, when something needs the Mac", async () => {
    const mac = fakeMac();
    const { hotspot, notify } = failover(mac);
    await hotspot.apply({ action: "configure", ssid: "Phone", password: "secret-pass", enabled: true });
    mac.calls.length = 0;
    mac.setOnline(false);
    for (let i = 0; i < HOTSPOT_FAILURES_TO_SWITCH - 1; i += 1) await hotspot.tick();
    expect(mac.calls).toEqual([]);
    await hotspot.tick();
    expect(mac.calls).toEqual(["join Phone secret-pass"]);
    expect(hotspot.state).toMatchObject({ onHotspot: true, last: { to: "hotspot", ok: true, automatic: true } });
    expect(notify).toHaveBeenCalledWith("The Mac's Wi-Fi dropped, so it joined Phone.");
  });

  it("keeps trying on a short backoff through an outage, and says nothing while offline", async () => {
    let now = 1_000_000;
    const mac = fakeMac({ joinWorks: false, online: false });
    const { hotspot, notify } = failover(mac, true, () => now);
    await hotspot.apply({ action: "configure", ssid: "Phone", password: "secret-pass", enabled: true });
    mac.calls.length = 0;
    const joins = () => mac.calls.filter((call) => call.startsWith("join")).length;
    for (let i = 0; i < HOTSPOT_FAILURES_TO_SWITCH; i += 1) await hotspot.tick();
    expect(joins()).toBe(1);
    expect(hotspot.state.last).toMatchObject({ ok: false, note: expect.stringContaining("is Personal Hotspot on?") });
    // Telegram and Cliq cannot carry it with no internet.
    expect(notify).not.toHaveBeenCalled();
    // Not before the wait, then once per wait: 30, 120, 300, 300 s.
    await hotspot.tick();
    expect(joins()).toBe(1);
    for (const wait of [...HOTSPOT_RETRY_BACKOFF_MS, HOTSPOT_RETRY_BACKOFF_MS.at(-1)!]) {
      now += wait;
      await hotspot.tick();
    }
    expect(joins()).toBe(5);
    expect(notify).not.toHaveBeenCalled();
    // The phone's hotspot comes up: joined, and only that is said.
    mac.setJoinWorks(true);
    now += 300_000;
    await hotspot.tick();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith("The Mac's Wi-Fi dropped, so it joined Phone.");
    await hotspot.tick();
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("says what went wrong once the Mac is back online, once", async () => {
    let now = 1_000_000;
    const mac = fakeMac({ joinWorks: false, online: false });
    const { hotspot, notify } = failover(mac, true, () => now);
    await hotspot.apply({ action: "configure", ssid: "Phone", password: "secret-pass", enabled: true });
    for (let i = 0; i < HOTSPOT_FAILURES_TO_SWITCH; i += 1) await hotspot.tick();
    now += HOTSPOT_RETRY_BACKOFF_MS[0]!;
    await hotspot.tick();
    now += 7 * 60_000;
    mac.setOnline(true);
    await hotspot.tick();
    await hotspot.tick();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![0]).toMatch(
      /^The Mac is back online after 8 min offline\. Couldn't join Phone: is Personal Hotspot on\?.* Squeak tried 2 times\.$/,
    );
  });

  it("leaves the network alone for a while after you switch by hand", async () => {
    let now = 1_000_000;
    const mac = fakeMac();
    const { hotspot } = failover(mac, true, () => now);
    await hotspot.apply({ action: "configure", ssid: "Phone", password: "secret-pass", enabled: true });
    await hotspot.apply({ action: "join" });
    await hotspot.apply({ action: "leave" });
    mac.setOnline(false);
    for (let i = 0; i < HOTSPOT_FAILURES_TO_SWITCH; i += 1) await hotspot.tick();
    expect(mac.calls.filter((call) => call.startsWith("join"))).toHaveLength(1);
    now += HOTSPOT_MANUAL_QUIET_MS;
    await hotspot.tick();
    expect(mac.calls.filter((call) => call.startsWith("join"))).toHaveLength(2);
  });

  it("switches on request, and back to the usual Wi-Fi by turning Wi-Fi off and on", async () => {
    const mac = fakeMac();
    const { hotspot, notify } = failover(mac);
    await hotspot.apply({ action: "configure", ssid: "Phone", password: "secret-pass", enabled: false });
    expect(await hotspot.apply({ action: "join" })).toMatchObject({ ok: true, state: { onHotspot: true } });
    expect(await hotspot.apply({ action: "leave" })).toMatchObject({ ok: true, state: { onHotspot: false } });
    expect(mac.calls).toEqual(["join Phone secret-pass", "cycle"]);
    expect(notify).not.toHaveBeenCalled();
  });
});

describe("probeInternet", () => {
  const answer = (status: number, body: string | null = null) => Promise.resolve(new Response(body, { status }));

  it("is online when only Apple's captive page is blocked, as on a managed network", async () => {
    const fetchImpl = (async (url: string | URL | Request) =>
      String(url).includes("captive.apple.com") ? Promise.reject(new Error("timeout")) : answer(204)) as typeof fetch;
    expect(await probeInternet(fetchImpl)).toBe(true);
  });

  it("is offline only when every look fails", async () => {
    expect(await probeInternet((async () => Promise.reject(new Error("offline"))) as typeof fetch)).toBe(false);
  });
});
