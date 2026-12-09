import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { logger } from "../utils/logger.js";
import { activeLocation, hostedLocation, readCloudConfig, writeCloudConfig } from "./config.js";
import { HostedCloud, hostedRelayUrl, type LegacyCloud } from "./hosted.js";
import { type CloudLocation } from "./location.js";

const dirs: string[] = [];
function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squeak-hosted-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const URL_ = hostedRelayUrl({});
const TOKEN = "account-token-0123456789";
const MAC_KEY = crypto.randomBytes(32).toString("base64url");
const OLD_CHANNEL = crypto.randomBytes(16).toString("base64url");
const FIREBASE: CloudLocation = {
  provider: "firebase",
  databaseUrl: "https://squeak-x-default-rtdb.asia-southeast1.firebasedatabase.app",
};

interface Relay {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  calls: Array<{ route: string; headers: Record<string, string>; body: unknown }>;
  provision: () => Response;
  me: () => Response;
}

function relay(overrides: Partial<Pick<Relay, "provision" | "me">> = {}): Relay {
  const r: Relay = {
    calls: [],
    me: overrides.me ?? (() => Response.json({ userId: "u1", email: "me@example.com", name: "" })),
    provision: overrides.provision ?? (() => new Response("{}", { status: 500 })),
    fetch: async (url, init) => {
      const route = url.replace(URL_, "");
      r.calls.push({
        route,
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      if (route === "/me") return r.me();
      if (route === "/account/macs/provision") return r.provision();
      return new Response("{}", { status: 404 });
    },
  };
  return r;
}

const okProvision = (macIdOf: () => string) => () =>
  Response.json({ macId: macIdOf(), key: MAC_KEY, createdAt: 1, rotated: false });

function build(opts: {
  dir: string;
  relay: Relay;
  current?: () => CloudLocation | null;
  legacy?: () => LegacyCloud | null;
  channelId?: string | null;
  moveTo?: (target: CloudLocation) => Promise<{ ok: boolean }>;
  restart?: () => void;
  retryMs?: number[];
  deferMove?: () => boolean;
  onSettled?: () => void;
}) {
  return new HostedCloud({
    supportDir: opts.dir,
    url: URL_,
    current: opts.current ?? (() => null),
    legacy: opts.legacy ?? (() => null),
    channelId: () => opts.channelId ?? null,
    moveTo:
      opts.moveTo ??
      (async () => {
        throw new Error("no move expected");
      }),
    restart: opts.restart ?? (() => undefined),
    ...(opts.deferMove ? { deferMove: opts.deferMove } : {}),
    ...(opts.onSettled ? { onSettled: opts.onSettled } : {}),
    fetch: opts.relay.fetch,
    retryMs: opts.retryMs ?? [1],
    name: () => "Test Mac",
  });
}

describe("hosted cloud", () => {
  it("a fresh install waits in needs-sign-in and never defaults to the shared server", () => {
    const dir = tmp();
    const hosted = build({ dir, relay: relay() });
    expect(hosted.view()).toMatchObject({ state: "needs-sign-in", legacy: null });
    expect(hosted.view().error).toBeUndefined();
    expect(activeLocation(readCloudConfig(dir), null)).toBeNull();
    expect(hosted.connect()).toBe(false);
  });

  it("provisions after sign-in: stores the key (0600), never logs it, and restarts a fresh install once", async () => {
    const dir = tmp();
    const spies = (["debug", "info", "warn", "error"] as const).map((l) => vi.spyOn(logger, l));
    const restart = vi.fn();
    const r = relay();
    r.provision = okProvision(() => (r.calls.at(-1)!.body as { macId: string }).macId);
    const hosted = build({ dir, relay: r, restart });
    expect(await hosted.signIn(TOKEN)).toEqual({ ok: true, email: "me@example.com" });
    await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(1));
    const call = r.calls.find((c) => c.route === "/account/macs/provision")!;
    expect(call.headers["x-squeak-account"]).toBe(TOKEN);
    const macId = (call.body as { macId: string }).macId;
    expect(macId).toMatch(/^[A-Za-z0-9_-]{22,64}$/);
    expect((call.body as { name: string }).name).toBe("Test Mac");
    const file = readCloudConfig(dir)!;
    expect(file.active).toBe("hosted");
    expect(file.hosted).toMatchObject({ provider: "catalyst", url: URL_, macKey: MAC_KEY, macId, hosted: true });
    expect(fs.statSync(path.join(dir, "cloud.json")).mode & 0o777).toBe(0o600);
    expect(fs.existsSync(path.join(dir, "hosted-account.json"))).toBe(false);
    expect(hosted.view()).toMatchObject({ state: "ready", email: "me@example.com", legacy: null });
    for (const spy of spies) expect(JSON.stringify(spy.mock.calls)).not.toContain(MAC_KEY);
    expect(JSON.stringify(hosted.view())).not.toContain(MAC_KEY);
    expect(activeLocation(file, null)).toEqual({
      provider: "catalyst",
      relayUrl: URL_,
      relayKey: MAC_KEY,
      hosted: true,
    });
  });

  it("one-step sign-in on a brand-new Mac: the ticket waits (0600) across the restart and is read once, young only", async () => {
    const dir = tmp();
    const restart = vi.fn();
    const r = relay();
    r.provision = okProvision(() => (r.calls.at(-1)!.body as { macId: string }).macId);
    const hosted = build({ dir, relay: r, restart });
    hosted.holdTicket("ticket-abc", 1_000);
    expect(fs.statSync(path.join(dir, "hosted-ticket.json")).mode & 0o777).toBe(0o600);
    expect(await hosted.signIn(TOKEN)).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(1));
    expect(readCloudConfig(dir)?.active).toBe("hosted");
    // The restarted daemon is a new object over the same folder.
    const again = build({ dir, relay: r });
    expect(again.heldTicket(1_000 + 60_000)).toBe("ticket-abc");
    expect(again.heldTicket(1_000 + 10 * 60_000)).toBeNull();
    expect(fs.existsSync(path.join(dir, "hosted-ticket.json"))).toBe(false);
    again.holdTicket("t2", 5);
    again.dropTicket();
    expect(again.heldTicket(6)).toBeNull();
  });

  it("a refused token (401) goes back to needs-sign-in and forgets the token", async () => {
    const dir = tmp();
    const r = relay({ provision: () => new Response(null, { status: 401 }) });
    const hosted = build({ dir, relay: r });
    await hosted.signIn(TOKEN);
    await vi.waitFor(() => expect(fs.existsSync(path.join(dir, "hosted-account.json"))).toBe(false));
    expect(hosted.view().state).toBe("needs-sign-in");
    expect(readCloudConfig(dir)?.hosted).toBeUndefined();
  });

  it("retries a network error with backoff, then connects", async () => {
    const dir = tmp();
    const restart = vi.fn();
    const r = relay();
    let tries = 0;
    r.provision = () => {
      tries += 1;
      if (tries < 3) throw new TypeError("fetch failed");
      return Response.json({ macId: (r.calls.at(-1)!.body as { macId: string }).macId, key: MAC_KEY });
    };
    const hosted = build({ dir, relay: r, restart });
    await hosted.signIn(TOKEN);
    expect(hosted.view().state).toBe("connecting");
    await vi.waitFor(() => expect(restart).toHaveBeenCalled(), { timeout: 3000 });
    expect(tries).toBe(3);
  });

  it("a revoked key (401 from the relay) clears it and needs sign-in again", () => {
    const dir = tmp();
    writeCloudConfig(dir, {
      active: "hosted",
      hosted: { provider: "catalyst", url: URL_, macKey: MAC_KEY, macId: OLD_CHANNEL, hosted: true },
    });
    const restart = vi.fn();
    const hosted = build({ dir, relay: relay(), restart });
    expect(hosted.view().state).toBe("ready");
    hosted.onUnauthorized();
    expect(readCloudConfig(dir)?.hosted).toBeUndefined();
    expect(readCloudConfig(dir)?.active).toBe("firebase");
    expect(restart).toHaveBeenCalledTimes(1);
    expect(hosted.view().state).toBe("needs-sign-in");
  });

  it("a legacy Firebase install keeps working until sign-in, then moves and records legacy: null", async () => {
    const dir = tmp();
    writeCloudConfig(dir, {
      active: "firebase",
      firebase: { databaseUrl: "https://x.firebaseio.com", projectId: "p" },
    });
    let onHostedStore = false;
    const r = relay();
    r.provision = okProvision(() => OLD_CHANNEL);
    const moves: CloudLocation[] = [];
    const hosted = build({
      dir,
      relay: r,
      channelId: OLD_CHANNEL,
      current: () => (onHostedStore ? hostedLocation(readCloudConfig(dir)!.hosted) : FIREBASE),
      legacy: () => (onHostedStore ? null : "firebase"),
      moveTo: async (target) => {
        moves.push(target);
        writeCloudConfig(dir, { ...readCloudConfig(dir)!, active: "hosted" });
        onHostedStore = true;
        return { ok: true };
      },
    });
    hosted.start();
    expect(hosted.view()).toMatchObject({ state: "needs-sign-in", legacy: "firebase" });
    expect(activeLocation(readCloudConfig(dir), null)).toEqual(
      FIREBASE.provider === "firebase" ? { provider: "firebase", databaseUrl: "https://x.firebaseio.com" } : null,
    );
    await hosted.signIn(TOKEN);
    await vi.waitFor(() => expect(hosted.view().state).toBe("ready"));
    expect(moves).toEqual([{ provider: "catalyst", relayUrl: URL_, relayKey: MAC_KEY, hosted: true }]);
    expect(hosted.view().legacy).toBeNull();
  });

  it("deferMove: a legacy Mac gets its key but does not move until move-now", async () => {
    const dir = tmp();
    const r = relay();
    r.provision = okProvision(() => OLD_CHANNEL);
    const moves: CloudLocation[] = [];
    const hosted = build({
      dir,
      relay: r,
      channelId: OLD_CHANNEL,
      current: () => FIREBASE,
      legacy: () => "firebase",
      deferMove: () => true,
      moveTo: async (target) => {
        moves.push(target);
        writeCloudConfig(dir, { ...readCloudConfig(dir)!, active: "hosted" });
        return { ok: true };
      },
    });
    await hosted.signIn(TOKEN);
    await vi.waitFor(() => expect(hosted.view()).toMatchObject({ state: "connecting", moveDeferred: true }));
    expect(readCloudConfig(dir)?.hosted?.macKey).toBe(MAC_KEY);
    expect(readCloudConfig(dir)?.active).toBe("firebase");
    expect(moves).toEqual([]);
    expect(hosted.moveNow()).toBe(true);
    await vi.waitFor(() => expect(hosted.view().state).toBe("ready"));
    expect(moves).toHaveLength(1);
    expect(r.calls.filter((c) => c.route === "/account/macs/provision")).toHaveLength(1);
  });

  it("a move that did not finish is retried, with the key already saved", async () => {
    const dir = tmp();
    const r = relay();
    r.provision = okProvision(() => OLD_CHANNEL);
    let attempts = 0;
    const hosted = build({
      dir,
      relay: r,
      channelId: OLD_CHANNEL,
      current: () => FIREBASE,
      legacy: () => "firebase",
      moveTo: async () => {
        attempts += 1;
        if (attempts === 1) return { ok: false };
        writeCloudConfig(dir, { ...readCloudConfig(dir)!, active: "hosted" });
        return { ok: true };
      },
    });
    await hosted.signIn(TOKEN);
    await vi.waitFor(() => expect(hosted.view().state).toBe("ready"), { timeout: 3000 });
    expect(attempts).toBe(2);
    expect(r.calls.filter((c) => c.route === "/account/macs/provision")).toHaveLength(1);
  });
});

describe("two origins: account (sign-in) and relay (device traffic)", () => {
  const FN = "https://squeak-60083782173.development.catalystserverless.in/server/squeak_relay";
  const APPSAIL = "https://squeak-relay-50047538056.development.catalystappsail.in";
  const held = (dir: string, extra: Record<string, unknown> = {}) =>
    writeCloudConfig(dir, {
      active: "hosted",
      hosted: {
        provider: "catalyst",
        url: URL_,
        macKey: MAC_KEY,
        macId: OLD_CHANNEL,
        hosted: true,
        ...extra,
      } as never,
    });

  it("setRelay moves like any move, saves only on success, and null puts it back", async () => {
    const dir = tmp();
    held(dir);
    const moves: string[] = [];
    let ok = true;
    const cloud = build({
      dir,
      relay: relay(),
      moveTo: async (t) => {
        moves.push((t as { relayUrl: string }).relayUrl);
        return { ok };
      },
    });
    expect(await cloud.setRelay("https://evil.catalystappsail.in")).toMatchObject({ ok: false });
    expect(moves).toEqual([]);
    ok = false;
    expect(await cloud.setRelay(APPSAIL)).toMatchObject({ ok: false });
    expect(readCloudConfig(dir)?.hosted?.relay).toBeUndefined();
    ok = true;
    expect(await cloud.setRelay(APPSAIL)).toEqual({ ok: true });
    expect(readCloudConfig(dir)?.hosted?.relay).toBe(APPSAIL);
    expect(await cloud.setRelay(null)).toEqual({ ok: true });
    expect(readCloudConfig(dir)?.hosted?.relay).toBeUndefined();
    expect(moves).toEqual([APPSAIL, APPSAIL, FN]);
  });
});
