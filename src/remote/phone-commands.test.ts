// Pins what every core phone kind answers on a bare Mac (no optional dependency wired) and to a bad shape, one verdict
// per kind. Written from the code before the kinds moved into src/remote/commands/ (04.11): a diff means a handler's
// guard, sentence or order changed. Regenerate only on a deliberate change: `UPDATE_GOLDEN=1 npx vitest run <this>`.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ChannelDoc } from "../cloud/store.js";
import type { FleetSnapshot } from "../fleet/fleet-monitor.js";
import type { ReplyOutcome } from "../fleet/reply-types.js";
import { CORE_COMMAND_KINDS } from "./command-kinds.js";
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

const BODIES: Record<string, Record<string, unknown>> = {
  bare: {},
  chat: { v: 1, sessionId: "s1", answersTurn: "turn-1", text: "hello", messageId: "m1", title: "T" },
  shaped: { v: 1, change: { x: 1 }, op: "hide", pondId: "p1", key: "k", range: "7d", action: "archive" },
};

describe("every core kind, on a bare Mac", () => {
  it("answers each body the way it always has", async () => {
    const t = await setUp();
    const kinds = [...CORE_COMMAND_KINDS].filter((kind) => kind !== "reply").sort();
    expect(kinds.length).toBeGreaterThan(30);
    const out: Record<string, unknown> = {};
    for (const kind of kinds) {
      for (const [name, extra] of Object.entries(BODIES)) {
        const id = `${kind}-${name}`;
        const verdict = await t.run(id, t.doc({ kind, ...extra }));
        out[id] = verdict;
      }
    }
    t.bridge.stop();
    const text = JSON.stringify(out, null, 1);
    const file = path.join(import.meta.dirname, "fixtures-view", "commands-bare.json");
    if (process.env.UPDATE_GOLDEN || !fs.existsSync(file)) fs.writeFileSync(file, `${text}\n`);
    expect(JSON.stringify(JSON.parse(text))).toBe(JSON.stringify(JSON.parse(fs.readFileSync(file, "utf8"))));
  });
});

describe("core phone command kinds", () => {
  it("names every kind the phone handler registry handles itself, so an add-on can never shadow one", () => {
    const source = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "remote-bridge.ts"), "utf8");
    const start = source.indexOf("private readonly handlers");
    const end = source.indexOf("  ]);", start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const handled = [...source.slice(start, end).matchAll(/^\s*\["([A-Za-z]+)", \(c\)/gm)].map((match) => match[1]!);
    expect(handled.length).toBeGreaterThan(20);
    for (const kind of handled) expect(CORE_COMMAND_KINDS.has(kind), kind).toBe(true);
  });
});
