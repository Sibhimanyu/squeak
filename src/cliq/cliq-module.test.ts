// The single door into Cliq (src/cliq/index.ts): with Cliq unconfigured the daemon starts, runs and stops without the
// module touching anything: no fleet thunk, no table, no request, no timer, no file.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SqueakConfig } from "../squeak/config.js";
import { cliqModule, type CliqModuleDeps } from "./index.js";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "squeak-cliq-module-"));
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

function harness(config: Partial<SqueakConfig> = {}) {
  const touched: string[] = [];
  const touch = (name: string) => () => {
    touched.push(name);
    throw new Error(`Cliq touched ${name} while unconfigured`);
  };
  const mirrorInbound = vi.fn(async () => ({}));
  const deps: CliqModuleDeps = {
    config: {
      cliqWebhookUrl: null,
      cliqTwoWay: null,
      supportDir: dir,
      remoteDatabaseUrl: null,
      ...config,
    } as SqueakConfig,
    envPath: path.join(dir, ".env"),
    location: () => null,
    accountUrl: () => null,
    cloud: touch("cloud") as never,
    nativeHost: { mirrorInbound },
    restart: touch("restart"),
    monitor: touch("monitor") as never,
    store: touch("store") as never,
    router: touch("router") as never,
    claudeLimits: touch("claudeLimits") as never,
    hookStatus: touch("hookStatus") as never,
    notifySettings: touch("notifySettings") as never,
    pushCounter: touch("pushCounter") as never,
    roomMoments: touch("roomMoments") as never,
    assistant: touch("assistant") as never,
  };
  return { deps, touched, mirrorInbound };
}

describe("cliqModule with Cliq unconfigured", () => {
  it("starts, answers and stops without touching the fleet, the network, the disk or a timer", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in this test"));
    const { deps, touched, mirrorInbound } = harness();
    const before = vi.getTimerCount();

    const cliq = cliqModule(deps);
    cliq.start();
    expect(cliq.active()).toBe(false);
    expect(cliq.state()).toEqual({ oneWay: false, twoWay: false });
    expect(cliq.roomSink(() => true).allowed("needs-you" as never)).toBe(false);
    cliq.post("an awake session ended");
    cliq.stop();

    expect(touched).toEqual([]);
    expect(mirrorInbound).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(before);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("builds the setup helpers cheaply: nothing from the fleet is read at construction", () => {
    const { deps, touched } = harness({
      cliqWebhookUrl: "https://cliq.zoho.in/api/v2/bots/squeak/incoming?zapikey=k",
    });
    const cliq = cliqModule(deps);
    expect(cliq.state()).toEqual({ oneWay: true, twoWay: false });
    expect(touched).toEqual([]);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("answers the control routes for an unconfigured Mac from the env file only", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in this test"));
    const { deps, touched } = harness();
    const cliq = cliqModule(deps);
    const view = (await cliq.controlRoutes.cliqHandlers()) as { relayReady: boolean };
    expect(view.relayReady).toBe(false);
    expect(await cliq.controlRoutes.cliqLinks()).toMatchObject({ enabled: false });
    expect(touched).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("cliqModule and the session host's mirror", () => {
  it("tells the host to look at Cliq's settings again when the daemon starts with two-way set, and not otherwise", async () => {
    const off = harness();
    cliqModule(off.deps).start();
    expect(off.mirrorInbound).not.toHaveBeenCalled();

    // The wizard restarts the daemon after saving a token or owner; the host kept running with no mirror.
    const on = harness({
      cliqTwoWay: { relaySecret: "s", ownerId: "9", ownerEmail: "a@b.c", relayId: "r", projectId: null },
    });
    cliqModule(on.deps).start();
    await vi.advanceTimersByTimeAsync(0);
    expect(on.mirrorInbound).toHaveBeenCalledWith({ kind: "reload" });
  });
});
