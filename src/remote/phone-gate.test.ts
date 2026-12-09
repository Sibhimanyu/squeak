// Pins what a phone message gets from the bridge's gate (signature, expiry, nonce, size) and its kind dispatch: each
// refusal's sentence and status, and one success per kind that moved to the registry. Green before and after 04.10.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ChannelDoc } from "../cloud/store.js";
import type { FleetSnapshot } from "../fleet/fleet-monitor.js";
import type { ReplyOutcome } from "../fleet/reply-types.js";
import { NonceLedger } from "./nonce-ledger.js";
import { ADDON_COMMAND_MAX_CHARS } from "./command-kinds.js";
import { RemoteBridge, type ChannelStore, type RemoteBridgeDependencies } from "./remote-bridge.js";
import { seal } from "./remote-crypto.js";
import { openTestChannel, requestTestPairing } from "./test-pairing.js";

const NOW = Date.parse("2026-09-25T03:00:00.000Z");

class MemoryStore implements ChannelStore {
  readonly docs = new Map<string, ChannelDoc>();
  async get(p: string) {
    return this.docs.get(p) ?? null;
  }
  async set(p: string, doc: ChannelDoc) {
    this.docs.set(p, doc);
  }
  async list(collection: string) {
    return [...this.docs.entries()]
      .filter(([p]) => p.startsWith(`${collection}/`) && !p.slice(collection.length + 1).includes("/"))
      .map(([p, doc]) => ({ id: p.split("/").pop()!, doc }));
  }
  async delete(p: string) {
    this.docs.delete(p);
  }
}

function deviceKey() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const x963 = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x!, "base64url"),
    Buffer.from(jwk.y!, "base64url"),
  ]).toString("base64");
  const sign = (message: string) =>
    crypto.sign("sha256", Buffer.from(message), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64");
  return { x963, sign };
}

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const EMPTY_SNAPSHOT = {
  sessions: [],
  active: [],
  attention: [],
  generatedAt: "",
  codexUsage: null,
} as unknown as FleetSnapshot;

function addonPhone(
  found: { disabled: true } | { handler: unknown },
): NonNullable<RemoteBridgeDependencies["addonPhone"]> {
  return {
    viewFields: () => ({}),
    sessionFields: () => ({}),
    command: (kind: string) => (kind === "flow" ? found : null),
    image: () => null,
    media: () => null,
  } as unknown as NonNullable<RemoteBridgeDependencies["addonPhone"]>;
}

async function setUp(extra: Partial<RemoteBridgeDependencies> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "phone-gate-"));
  dirs.push(dir);
  const nowRef = { now: NOW };
  const refreshUsage = vi.fn(async () => ({ refreshed: true, throttled: false }));
  const bridge = new RemoteBridge({
    configPath: path.join(dir, "remote.json"),
    projectId: "squeak-test",
    store: new MemoryStore(),
    replier: {
      lastTurnText: () => "Pick one?",
      lastTurnId: () => "turn-1",
      send: vi.fn(async () => ({ status: "started", via: "conductor" }) as ReplyOutcome),
      stopTurn: vi.fn(async () => ({ ok: true }) as const),
    },
    snapshot: () => EMPTY_SNAPSHOT,
    refreshUsage,
    stats: async () => ({}) as never,
    answerer: null,
    now: () => nowRef.now,
    macName: "Test Mac",
    ...extra,
  });
  const payload = openTestChannel(bridge);
  const phone = deviceKey();
  requestTestPairing(bridge, "iphone-1", "iPhone", phone.x963);
  await bridge.tick();
  await bridge.approve("iphone-1");
  const config = (bridge as unknown as { config: Parameters<RemoteBridge["handleCommand"]>[0] }).config;
  const doc = (body: Record<string, unknown>, signer = phone, deviceId = "iphone-1"): ChannelDoc => {
    const box = seal(payload.k, {
      v: 1,
      nonce: crypto.randomBytes(16).toString("hex"),
      expiresAt: nowRef.now + 60_000,
      ...body,
    });
    return { box, sig: signer.sign(box), device: deviceId } as ChannelDoc;
  };
  const run = (id: string, d: ChannelDoc) => bridge.handleCommand(config, id, d);
  return { bridge, refreshUsage, nowRef, dir, payload, phone, config, doc, run };
}

describe("the phone gate: what a message must pass before any kind sees it", () => {
  it("answers a bad signature, an unknown device or an unsigned box with nothing at all", async () => {
    const t = await setUp();
    expect(await t.run("a", t.doc({ kind: "usage" }, deviceKey()))).toEqual({ write: false, result: {} });
    expect(await t.run("b", t.doc({ kind: "usage" }, t.phone, "nobody"))).toEqual({ write: false, result: {} });
    const unsigned = { ...t.doc({ kind: "usage" }) } as { sig?: string };
    delete unsigned.sig;
    expect(await t.run("c", unsigned as ChannelDoc)).toEqual({ write: false, result: {} });
    expect(t.refreshUsage).not.toHaveBeenCalled();
    t.bridge.stop();
  });

  it("refuses an expired command and one claiming to outlive ten minutes, with the same sentence", async () => {
    const t = await setUp();
    const sentence = "That reply expired before this Mac saw it. Send it again.";
    expect(await t.run("a", t.doc({ kind: "usage", expiresAt: NOW - 1 }))).toEqual({
      write: true,
      result: { id: "a", status: "refused", reason: sentence },
    });
    expect((await t.run("b", t.doc({ kind: "usage", expiresAt: NOW + 10 * 60_000 + 1 }))).result).toEqual({
      id: "b",
      status: "refused",
      reason: sentence,
    });
    expect((await t.run("c", t.doc({ kind: "usage", expiresAt: "soon" }))).result).toEqual({
      id: "c",
      status: "refused",
      reason: sentence,
    });
    expect(t.refreshUsage).not.toHaveBeenCalled();
    t.bridge.stop();
  });

  it("refuses a replayed nonce and a nonce shorter than sixteen characters", async () => {
    const t = await setUp();
    const first = t.doc({ kind: "usage", nonce: "r".repeat(20) });
    expect((await t.run("a", first)).result).toMatchObject({ id: "a", status: "sent" });
    expect(await t.run("b", first)).toEqual({
      write: true,
      result: { id: "b", status: "refused", reason: "That reply was already received." },
    });
    const refusal = (id: string) => ({ id, status: "refused", reason: "That reply was already received." });
    expect((await t.run("c", t.doc({ kind: "usage", nonce: "short" }))).result).toEqual(refusal("c"));
    expect((await t.run("d", t.doc({ kind: "usage", nonce: undefined }))).result).toEqual(refusal("d"));
    expect(t.refreshUsage).toHaveBeenCalledTimes(1);
    t.bridge.stop();
  });

  it("spends the nonce even when the kind then refuses", async () => {
    const t = await setUp({ refreshUsage: null });
    const signed = t.doc({ kind: "usage", nonce: "q".repeat(20) });
    expect((await t.run("a", signed)).result).toMatchObject({
      status: "refused",
      reason: "This Mac can't refresh usage from a phone.",
    });
    expect((await t.run("b", signed)).result).toMatchObject({ reason: "That reply was already received." });
    t.bridge.stop();
  });

  it("forgets a nonce once its expiry has passed", async () => {
    const t = await setUp();
    const signed = t.doc({ kind: "usage", nonce: "p".repeat(20), expiresAt: NOW + 1_000 });
    expect((await t.run("a", signed)).result).toMatchObject({ status: "sent" });
    t.nowRef.now = NOW + 2_000;
    // Past its expiry the same box is refused as expired, not as replayed.
    expect((await t.run("b", signed)).result).toMatchObject({ reason: expect.stringContaining("expired") });
    t.bridge.stop();
  });

  it("refuses an unknown kind", async () => {
    const t = await setUp();
    expect((await t.run("a", t.doc({ kind: "nonsense" }))).result).toEqual({
      id: "a",
      status: "refused",
      reason: "Not a request this Mac understands.",
    });
    t.bridge.stop();
  });

  it("refuses an add-on kind while its add-on is off, and one over the size cap", async () => {
    const off = await setUp({ addonPhone: addonPhone({ disabled: true }) });
    expect((await off.run("a", off.doc({ kind: "flow" }))).result).toEqual({
      id: "a",
      status: "refused",
      reason: "This Mac can't answer that from a phone.",
    });
    off.bridge.stop();

    const handler = vi.fn(async () => ({ ok: true as const, said: "done" }));
    const on = await setUp({ addonPhone: addonPhone({ handler }) });
    expect((await on.run("a", on.doc({ kind: "flow" }))).result).toEqual({ id: "a", status: "sent", said: "done" });
    const big = await on.run("b", on.doc({ kind: "flow", pad: "x".repeat(ADDON_COMMAND_MAX_CHARS) }));
    expect(big.result).toEqual({ id: "b", status: "refused", reason: "Not a request this Mac understands." });
    expect(handler).toHaveBeenCalledTimes(1);
    on.bridge.stop();
  });
});

describe("one success per kind that moves into the registry", () => {
  it("native, hotspot, awake, notify and sendDefault reach their own handlers", async () => {
    const t = await setUp();
    expect((await t.run("native", t.doc({ kind: "native" }))).result).toEqual({
      id: "native",
      status: "refused",
      reason: "This Mac can't take Squeak chat actions from a phone.",
    });
    for (const kind of ["hotspot", "awake", "notify", "sendDefault"]) {
      expect((await t.run(kind, t.doc({ kind }))).result, kind).toMatchObject({ id: kind, status: "refused" });
    }
    t.bridge.stop();
  });

  it("a plain reply (no kind, or kind reply) still goes the reply path", async () => {
    const t = await setUp();
    expect((await t.run("a", t.doc({ sessionId: "s1", answersTurn: "turn-1", text: "  " }))).result).toEqual({
      id: "a",
      status: "refused",
      reason: "There is nothing to send.",
    });
    expect((await t.run("b", t.doc({ kind: "reply", text: 4 }))).result).toEqual({
      id: "b",
      status: "refused",
      reason: "Not a reply this Mac understands.",
    });
    t.bridge.stop();
  });
});

function ledgerDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nonce-ledger-"));
  dirs.push(dir);
  return dir;
}

function ledgerBridge(dir: string, now: () => number) {
  return new RemoteBridge({
    configPath: path.join(dir, "remote.json"),
    projectId: "squeak-test",
    store: new MemoryStore(),
    replier: {
      lastTurnText: () => "Pick one?",
      lastTurnId: () => "turn-1",
      send: vi.fn(async () => ({ status: "started", via: "conductor" }) as ReplyOutcome),
    },
    snapshot: () =>
      ({ sessions: [], active: [], attention: [], generatedAt: "", codexUsage: null }) as unknown as FleetSnapshot,
    refreshUsage: async () => ({ refreshed: true, throttled: false }),
    answerer: null,
    now,
    macName: "Test Mac",
  });
}

describe("the nonce ledger", () => {
  it("remembers a nonce across a restart (a new ledger over the same file)", () => {
    const dir = ledgerDir();
    const first = new NonceLedger(dir, () => NOW);
    expect(first.has("a".repeat(20))).toBe(false);
    first.add("a".repeat(20), NOW + 60_000);
    first.flush();
    const second = new NonceLedger(dir, () => NOW + 1_000);
    expect(second.has("a".repeat(20))).toBe(true);
    expect(second.has("b".repeat(20))).toBe(false);
  });

  it("writes a 0600 file in the support directory", () => {
    const dir = ledgerDir();
    const ledger = new NonceLedger(dir, () => NOW);
    ledger.add("a".repeat(20), NOW + 60_000);
    ledger.flush();
    const file = path.join(dir, "phone-nonces.json");
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(dir)).toEqual(["phone-nonces.json"]);
  });

  it("a replayed nonce is refused across a restart", async () => {
    const dir = ledgerDir();
    const first = ledgerBridge(dir, () => NOW);
    const payload = openTestChannel(first);
    const phone = deviceKey();
    requestTestPairing(first, "iphone-1", "iPhone", phone.x963);
    await first.tick();
    await first.approve("iphone-1");
    const box = seal(payload.k, { v: 1, kind: "usage", nonce: "z".repeat(24), expiresAt: NOW + 60_000 });
    const signed = { box, sig: phone.sign(box), device: "iphone-1" } as ChannelDoc;
    const configOf = (bridge: RemoteBridge) =>
      (bridge as unknown as { config: Parameters<RemoteBridge["handleCommand"]>[0] }).config;

    expect((await first.handleCommand(configOf(first), "a", signed)).result).toMatchObject({ status: "sent" });
    first.stop();

    // The daemon restarts: a new bridge over the same support directory.
    const second = ledgerBridge(dir, () => NOW + 30_000);
    expect(await second.handleCommand(configOf(second), "b", signed)).toEqual({
      write: true,
      result: { id: "b", status: "refused", reason: "That reply was already received." },
    });
    second.stop();
  });
});
