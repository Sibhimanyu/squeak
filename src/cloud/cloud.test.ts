import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { HookIngressServer } from "../fleet/hook-ingress.js";
import { FakeRtdb } from "../remote/fake-rtdb.js";
import { pairingCode } from "../remote/remote-crypto.js";
import { RtdbRest } from "../remote/rtdb-rest.js";
import { openFromMember, sealToMember } from "../flotilla/crypto.js";
import { connectionOf } from "../flotilla/connection.js";
import { activeLocation, readCloudConfig, relayUrlOf, writeCloudConfig } from "./config.js";
import { HttpAccountRelay, readDeviceRequest } from "./account.js";
import {
  CLIENT_HEADER,
  UPDATE_LINE,
  loadMacVersion,
  macClientHeaders,
  setMacVersion,
  updateGate,
} from "./client-version.js";
import { CloudControl } from "./control.js";
import { CatalystStore } from "./catalyst-store.js";
import { relayBaseUrl, type CloudLocation } from "./location.js";
import { movePath, readGatewayMove, readPhoneMove, sealGatewayMove, sealPhoneMove, watchGatewayMove } from "./move.js";
import { SwitchableStore } from "./switchable-store.js";

const dirs: string[] = [];
const fakes: FakeRtdb[] = [];
const servers: HookIngressServer[] = [];
function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squeak-cloud-"));
  dirs.push(dir);
  return dir;
}
afterEach(async () => {
  updateGate.reset();
  setMacVersion("dev");
  for (const s of servers.splice(0)) await s.stop();
  for (const f of fakes.splice(0)) await f.stop();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const RELAY = "https://squeak-1234.development.catalystserverless.in/server/squeak_relay";
const RELAY_KEY = crypto.randomBytes(32).toString("base64url");
const CHANNEL = crypto.randomBytes(16).toString("base64url");
const CHANNEL_KEY = crypto.randomBytes(32).toString("base64");
const FIREBASE = {
  provider: "firebase",
  databaseUrl: "https://squeak-x-default-rtdb.asia-southeast1.firebasedatabase.app",
} as const;
const CATALYST: CloudLocation = { provider: "catalyst", relayUrl: RELAY, relayKey: RELAY_KEY };

async function fakeStore(): Promise<{ fake: FakeRtdb; store: RtdbRest }> {
  const fake = new FakeRtdb();
  fakes.push(fake);
  return { fake, store: new RtdbRest(await fake.start()) };
}

describe("relay URL and location checks", () => {
  it("accepts only an https Catalyst host and normalizes it", () => {
    expect(relayBaseUrl(`${RELAY}/`)).toBe(RELAY);
    expect(relayBaseUrl("https://x.catalystappsail.com/server/squeak_relay?a=1#b")).toBe(
      "https://x.catalystappsail.com/server/squeak_relay",
    );
    for (const bad of [
      "http://x.catalystserverless.in/server/squeak_relay",
      "https://catalystserverless.in.evil.com/server/squeak_relay",
      "https://evil.com/server/squeak_relay",
      "https://u:p@x.catalystserverless.in/server/squeak_relay",
      "https://x.catalystserverless.in:8443/server/squeak_relay",
      "https://x.catalystserverless.xyz/server/squeak_relay",
      42,
    ]) {
      expect(relayBaseUrl(bad)).toBeNull();
    }
  });
});

describe("cloud.json and the factory", () => {
  it("is written 0600 and atomically, and read back with bad fields dropped", () => {
    const dir = tmp();
    writeCloudConfig(dir, {
      active: "catalyst",
      firebase: { databaseUrl: FIREBASE.databaseUrl, projectId: "squeak-x" },
      catalyst: {
        projectId: "123",
        projectName: "squeak",
        dc: "in",
        appUrl: "https://squeak-1234.development.catalystserverless.in",
        relayKey: RELAY_KEY,
        deployedVersion: "1",
      },
    });
    const file = path.join(dir, "cloud.json");
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(dir)).toEqual(["cloud.json"]);
    const config = readCloudConfig(dir)!;
    expect(config.active).toBe("catalyst");
    expect(relayUrlOf(config.catalyst)).toBe(RELAY);
    expect(activeLocation(config, null)).toEqual(CATALYST);
    fs.writeFileSync(
      file,
      JSON.stringify({ active: 7, catalyst: { dc: 5, relayKey: 1 }, firebase: { databaseUrl: 3 } }),
    );
    expect(readCloudConfig(dir)).toEqual({
      active: "firebase",
      catalyst: { projectId: null, projectName: null, dc: "in", appUrl: null, relayKey: null, deployedVersion: null },
    });
  });
});

describe("SwitchableStore", () => {
  it("reads the old store for a while after a switch, and writes only the new one", async () => {
    const a = await fakeStore();
    const b = await fakeStore();
    const store = new SwitchableStore(a.store, FIREBASE);
    await store.set("channels/c/commands/1", { box: "old" });
    const woke: number[] = [];
    store.watch("channels/c/commands", () => woke.push(1));
    store.switchTo(b.store, CATALYST);
    expect(store.location).toEqual(CATALYST);
    await store.set("channels/c/commands/2", { box: "new" });
    expect(b.fake.tree.get("channels/c/commands/2")?.box).toBe("new");
    expect(a.fake.tree.get("channels/c/commands/2")).toBeNull();
    expect((await store.get("channels/c/commands/1"))?.box).toBe("old");
    expect((await store.list("channels/c/commands")).map((i) => i.id).sort()).toEqual(["1", "2"]);
    await store.delete("channels/c/commands/1");
    expect(a.fake.tree.get("channels/c/commands/1")).toBeNull();
    expect(woke.length).toBeGreaterThan(0);
    store.endPrevious();
    expect(store.readingOld).toBe(false);
  });
});

describe("the move document", () => {
  it("is sealed with the channel key for a phone and bound to its id for the add-on", () => {
    const phone = sealPhoneMove(CHANNEL_KEY, CATALYST, 123);
    expect(phone.at).toBe(123);
    expect(readPhoneMove(CHANNEL_KEY, phone)).toEqual({ location: CATALYST, at: 123 });
    expect(readPhoneMove(crypto.randomBytes(32).toString("base64"), phone)).toBeNull();
    const moved = sealGatewayMove(CHANNEL_KEY, FIREBASE, 456);
    expect(readGatewayMove(CHANNEL_KEY, moved)).toEqual({ location: FIREBASE, at: 456 });
    // The phone's copy has no HMAC; the add-on refuses it. A doc forged under another id is refused too.
    expect(readGatewayMove(CHANNEL_KEY, phone)).toBeNull();
    expect(readGatewayMove(CHANNEL_KEY, { ...moved, sig: "0".repeat(64) })).toBeNull();
    expect(movePath(CHANNEL)).toBe(`channels/${CHANNEL}/state/move`);
  });

  it("is acted on by the add-on once, only when verified and newer", async () => {
    const { fake, store } = await fakeStore();
    const moves: number[] = [];
    let last = 0;
    const stop = watchGatewayMove({
      store,
      channel: CHANNEL,
      key: CHANNEL_KEY,
      lastAt: () => last,
      onMove: (move) => {
        last = move.at;
        moves.push(move.at);
      },
      pollMs: 20,
    });
    // Unverified: another key's seal, and a plain phone-style doc.
    fake.tree.set(movePath(CHANNEL), sealGatewayMove(crypto.randomBytes(32).toString("base64"), CATALYST, 10));
    await new Promise((r) => setTimeout(r, 80));
    expect(moves).toEqual([]);
    fake.tree.set(movePath(CHANNEL), sealGatewayMove(CHANNEL_KEY, CATALYST, 20));
    await until(() => moves.length === 1);
    // The same or an older move is not replayed.
    fake.tree.set(movePath(CHANNEL), sealGatewayMove(CHANNEL_KEY, FIREBASE, 20));
    fake.tree.set(movePath(CHANNEL), sealGatewayMove(CHANNEL_KEY, FIREBASE, 5));
    await new Promise((r) => setTimeout(r, 80));
    expect(moves).toEqual([20]);
    stop();
  });
});

async function until(condition: () => boolean, ms = 3000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe("CloudControl", () => {
  async function setup(opts: { connect?: boolean } = {}) {
    const dir = tmp();
    const a = await fakeStore();
    const b = await fakeStore();
    writeCloudConfig(dir, {
      active: "firebase",
      firebase: { databaseUrl: FIREBASE.databaseUrl, projectId: "squeak-x" },
      hosted: { provider: "catalyst", url: RELAY, macKey: RELAY_KEY, macId: CHANNEL, hosted: true },
    });
    const store = new SwitchableStore(a.store, FIREBASE);
    const announced: CloudLocation[] = [];
    const control = new CloudControl({
      supportDir: dir,
      hosted: {
        view: () => ({ state: "needs-sign-in", legacy: "firebase" }) as never,
        connect: () => opts.connect ?? false,
        moveNow: () => opts.connect ?? false,
        setRelay: async () => ({ ok: false }),
      },
      store,
      firebase: () => ({ databaseUrl: FIREBASE.databaseUrl, projectId: "squeak-x" }),
      makeStore: (location) => (location.provider === "catalyst" ? b.store : a.store),
      announceMove: async (target) => {
        announced.push(target);
      },
      noticeTimeoutMs: 2000,
    });
    return { dir, a, b, store, control, announced };
  }

  it("moves onto the hosted relay: announces on the old store, switches, saves, and reads the old store for stragglers", async () => {
    const { control, store, a, b, announced, dir } = await setup();
    await a.store.set("channels/c/commands/1", { box: "straggler" });
    const target: CloudLocation = { provider: "catalyst", relayUrl: RELAY, relayKey: RELAY_KEY, hosted: true };
    expect(await control.moveTo(target)).toEqual({ ok: true });
    expect(announced).toEqual([target]);
    expect(store.location).toEqual(target);
    expect(readCloudConfig(dir)!.active).toBe("hosted");
    expect((await store.get("channels/c/commands/1"))?.box).toBe("straggler");
    await store.set("channels/c/state/x", { box: "n" });
    expect(b.fake.tree.get("channels/c/state/x")?.box).toBe("n");
  });

  describe("routes", () => {
    async function ingress(opts: { connect?: boolean } = {}) {
      const s = await setup(opts);
      const probe = net.createServer();
      const port = await new Promise<number>((resolve) =>
        probe.listen(0, "127.0.0.1", () => {
          const p = (probe.address() as net.AddressInfo).port;
          probe.close(() => resolve(p));
        }),
      );
      const tokenPath = path.join(s.dir, "hook-token");
      const server = new HookIngressServer({ port, tokenPath, onEvent: () => undefined });
      await server.start();
      servers.push(server);
      server.setControl({
        sessionMessage: () => ({}),
        reply: async () => ({}),
        cloud: { handle: (method, route, body) => s.control.handle(method, route, body) },
      });
      const auth = { "x-squeak-token": fs.readFileSync(tokenPath, "utf8").trim(), "content-type": "application/json" };
      const base = `http://127.0.0.1:${port}/control/cloud`;
      return { ...s, auth, base };
    }

    it("is token-gated, has no CORS header and answers the contract's shapes", async () => {
      const { base, auth } = await ingress();
      expect((await fetch(base)).status).toBe(403);
      expect((await fetch(`${base}/hosted/connect`, { method: "POST", body: "{}" })).status).toBe(403);
      const view = await fetch(base, { headers: auth });
      expect(view.status).toBe(200);
      expect(view.headers.get("access-control-allow-origin")).toBeNull();
      const body = (await view.json()) as {
        active: string;
        hosted: Record<string, unknown>;
        firebase: Record<string, unknown>;
        catalyst: { configured: boolean };
      };
      expect(body.active).toBe("firebase");
      expect(body.hosted).toEqual({ state: "needs-sign-in", legacy: "firebase" });
      expect(body.firebase).toMatchObject({ configured: true, projectId: "squeak-x", lastTest: null });
      expect(JSON.stringify(body)).not.toContain(RELAY_KEY);
    });

    it("connect: 409 without an account, 202 with one, strict body", async () => {
      const none = await ingress();
      const refused = await fetch(`${none.base}/hosted/connect`, { method: "POST", headers: none.auth, body: "{}" });
      expect(refused.status).toBe(409);
      expect(await refused.json()).toEqual({ error: "not-signed-in" });
      const some = await ingress({ connect: true });
      expect(
        (await fetch(`${some.base}/hosted/connect`, { method: "POST", headers: some.auth, body: "{}" })).status,
      ).toBe(202);
      expect(
        (await fetch(`${some.base}/hosted/connect`, { method: "POST", headers: some.auth, body: '{"x":1}' })).status,
      ).toBe(400);
    });
  });
});

const BASE = "https://app.catalystserverless.in/server/squeak_relay";
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]);

const relayWith = (answer: () => Response, seen: Array<{ url: string; key: unknown }> = []) =>
  new HttpAccountRelay(BASE, "k".repeat(32), async (url, init) => {
    seen.push({ url, key: (init?.headers as Record<string, string>)["x-squeak-relay"] });
    return answer();
  });

describe("HttpAccountRelay.fetchAvatar", () => {
  it("404 is no photo; other failures and non-JPEG or oversized answers throw", async () => {
    expect(await relayWith(() => new Response("", { status: 404 })).fetchAvatar("u1")).toBeNull();
    await expect(relayWith(() => new Response("", { status: 500 })).fetchAvatar("u1")).rejects.toThrow();
    await expect(relayWith(() => new Response("<html>", { status: 200 })).fetchAvatar("u1")).rejects.toThrow();
    const big = Buffer.concat([JPEG, Buffer.alloc(70_000)]);
    await expect(relayWith(() => new Response(big, { status: 200 })).fetchAvatar("u1")).rejects.toThrow();
  });
});

describe("a web browser's device request (base64url keys)", () => {
  it("reads base64url keys, canonicalises them, and seals/pairs the same as standard base64", () => {
    const pair = () => {
      const k = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
      const jwk = k.publicKey.export({ format: "jwk" });
      const raw = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]);
      return { k, raw };
    };
    const device = pair();
    const box = pair();
    const doc = (publicKey: string, boxKey: string) => ({
      v: 1,
      reqId: "r1",
      userId: "u",
      email: "a@b.c",
      name: "Web",
      publicKey,
      boxKey,
      at: 1,
    });
    const req = readDeviceRequest("r1", doc(device.raw.toString("base64url"), box.raw.toString("base64url")))!;
    expect(req.publicKey).toBe(device.raw.toString("base64"));
    expect(req.boxKey).toBe(box.raw.toString("base64"));
    expect(pairingCode(req.publicKey)).toBe(pairingCode(device.raw.toString("base64url")));
    const std = readDeviceRequest("r1", doc(device.raw.toString("base64"), box.raw.toString("base64")))!;
    expect(std.publicKey).toBe(req.publicKey);
    const sealed = sealToMember(req.boxKey, { hello: "web" });
    const priv = box.k.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
    expect(openFromMember(priv, sealed)).toEqual({ hello: "web" });
    expect(readDeviceRequest("r1", doc("a=b", box.raw.toString("base64url")))).toBeNull();
  });
});

describe("the client header (#133)", () => {
  it("says mac/<version> from the app's claim file, and mac/dev without one", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squeak-cv-"));
    try {
      expect(loadMacVersion(dir)).toBe("dev");
      expect(macClientHeaders()).toEqual({ [CLIENT_HEADER]: "mac/dev" });
      fs.writeFileSync(path.join(dir, "app-install.json"), JSON.stringify({ v: 1, version: "2.35.0" }));
      loadMacVersion(dir);
      expect(macClientHeaders()).toEqual({ "x-squeak-client": "mac/2.35.0" });
      fs.writeFileSync(path.join(dir, "app-install.json"), JSON.stringify({ v: 1, version: "bad value\n" }));
      loadMacVersion(dir);
      expect(macClientHeaders()["x-squeak-client"]).toBe("mac/2.35.0");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is on every call the Catalyst store makes, and a 426 turns the connection into the update line", async () => {
    setMacVersion("2.34.8");
    const seen: Array<Record<string, string>> = [];
    let changed = 0;
    updateGate.onChange(() => changed++);
    const store = new CatalystStore({
      baseUrl: "https://relay.catalystappsail.in",
      macKey: "m".repeat(43),
      fetch: async (_url, init) => {
        seen.push(init?.headers as Record<string, string>);
        return new Response(JSON.stringify({ error: "update-required", message: UPDATE_LINE }), { status: 426 });
      },
    });
    await expect(store.get("channels/PPPPPPPPPPPPPPPPPPPPPPPP/room/x")).rejects.toThrow(/426/);
    expect(seen[0]).toMatchObject({ "x-squeak-mac-key": "m".repeat(43), "x-squeak-client": "mac/2.34.8" });
    expect(updateGate.required).toBe(true);
    expect(changed).toBe(1);
    expect(connectionOf({ stream: "live", reachable: false, owner: true, updateRequired: true })).toEqual({
      state: "update-required",
      line: "Update Squeak to keep using shared Ponds",
    });
    expect(UPDATE_LINE).toBe("Update Squeak to keep using shared Ponds");
  });
});
