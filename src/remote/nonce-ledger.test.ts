// The nonce ledger: a replayed phone nonce is refused across a daemon restart, and the file behind it is small, private,
// tolerant of damage and never on the message's path.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ChannelDoc } from "../cloud/store.js";
import type { FleetSnapshot } from "../fleet/fleet-monitor.js";
import type { ReplyOutcome } from "../fleet/reply-types.js";
import { NONCE_LEDGER_MAX, NonceLedger } from "./nonce-ledger.js";
import { MAX_COMMAND_LIFETIME_MS, RemoteBridge, type ChannelStore } from "./remote-bridge.js";
import { seal } from "./remote-crypto.js";
import { openTestChannel, requestTestPairing } from "./test-pairing.js";

const NOW = Date.parse("2026-09-25T03:00:00.000Z");

const dirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nonce-ledger-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("NonceLedger", () => {
  it("remembers a nonce across a restart (a new ledger over the same file)", () => {
    const dir = tempDir();
    const first = new NonceLedger(dir, () => NOW);
    expect(first.has("a".repeat(20))).toBe(false);
    first.add("a".repeat(20), NOW + 60_000);
    first.flush();
    const second = new NonceLedger(dir, () => NOW + 1_000);
    expect(second.has("a".repeat(20))).toBe(true);
    expect(second.has("b".repeat(20))).toBe(false);
  });

  it("writes a 0600 file in the support directory", () => {
    const dir = tempDir();
    const ledger = new NonceLedger(dir, () => NOW);
    ledger.add("a".repeat(20), NOW + 60_000);
    ledger.flush();
    const file = path.join(dir, "phone-nonces.json");
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(dir)).toEqual(["phone-nonces.json"]);
  });

  it("starts empty from a damaged or wrongly shaped file", () => {
    for (const body of ["{not json", "[1,2]", '"x"', '{"seen":5}', '{"seen":{"n":"soon"}}']) {
      const dir = tempDir();
      fs.writeFileSync(path.join(dir, "phone-nonces.json"), body);
      const ledger = new NonceLedger(dir, () => NOW);
      expect(ledger.has("n")).toBe(false);
      ledger.add("a".repeat(20), NOW + 60_000);
      expect(ledger.has("a".repeat(20))).toBe(true);
    }
  });

  it("prunes entries past their expiry, on load and on prune", () => {
    const dir = tempDir();
    const first = new NonceLedger(dir, () => NOW);
    first.add("old".padEnd(20, "x"), NOW + 1_000);
    first.add("new".padEnd(20, "x"), NOW + 60_000);
    first.flush();
    const later = new NonceLedger(dir, () => NOW + 5_000);
    expect(later.has("old".padEnd(20, "x"))).toBe(false);
    expect(later.has("new".padEnd(20, "x"))).toBe(true);
    later.prune(NOW + 120_000);
    expect(later.has("new".padEnd(20, "x"))).toBe(false);
  });

  it("ignores an entry the file claims lives longer than the ten-minute window", () => {
    const dir = tempDir();
    fs.writeFileSync(
      path.join(dir, "phone-nonces.json"),
      JSON.stringify({ seen: { forever: NOW + 24 * 3_600_000, fine: NOW + 1_000 } }),
    );
    const ledger = new NonceLedger(dir, () => NOW);
    expect(ledger.has("forever")).toBe(false);
    expect(ledger.has("fine")).toBe(true);
  });

  it("stays bounded, dropping the entries nearest their expiry first", () => {
    const ledger = new NonceLedger(tempDir(), () => NOW);
    for (let i = 0; i < NONCE_LEDGER_MAX + 50; i++) {
      ledger.add(`nonce-${i}`.padEnd(20, "x"), NOW + 1_000 + i);
    }
    expect(ledger.size()).toBe(NONCE_LEDGER_MAX);
    expect(ledger.has("nonce-0".padEnd(20, "x"))).toBe(false);
    expect(ledger.has(`nonce-${NONCE_LEDGER_MAX + 49}`.padEnd(20, "x"))).toBe(true);
  });

  it("never writes inside add: the file is written later, off the message's path", () => {
    vi.useFakeTimers();
    const dir = tempDir();
    const ledger = new NonceLedger(dir, () => NOW);
    ledger.add("a".repeat(20), NOW + 60_000);
    expect(fs.existsSync(path.join(dir, "phone-nonces.json"))).toBe(false);
    vi.runAllTimers();
    expect(fs.existsSync(path.join(dir, "phone-nonces.json"))).toBe(true);
  });

  it("keeps working when the file cannot be written", () => {
    const dir = tempDir();
    const ledger = new NonceLedger(path.join(dir, "missing", "deeper"), () => NOW);
    ledger.add("a".repeat(20), NOW + 60_000);
    expect(() => ledger.flush()).not.toThrow();
    expect(ledger.has("a".repeat(20))).toBe(true);
  });

  it("agrees with the command lifetime the bridge allows", () => {
    expect(MAX_COMMAND_LIFETIME_MS).toBe(10 * 60_000);
  });
});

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

function bridgeOver(dir: string, now: () => number) {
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

describe("a replayed nonce across a restart", () => {
  it("a replayed nonce is refused across a restart", async () => {
    const dir = tempDir();
    const first = bridgeOver(dir, () => NOW);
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
    const second = bridgeOver(dir, () => NOW + 30_000);
    expect(await second.handleCommand(configOf(second), "b", signed)).toEqual({
      write: true,
      result: { id: "b", status: "refused", reason: "That reply was already received." },
    });
    second.stop();
  });
});
