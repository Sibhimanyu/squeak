import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { ChannelDoc } from "../cloud/store.js";
import type { FleetSnapshot } from "../fleet/fleet-monitor.js";
import { CHANGE_PUBLISH_DELAY_MS, CHANGE_PUBLISH_MIN_GAP_MS } from "./publish.js";
import { RemoteBridge } from "./remote-bridge.js";
import { openTestChannel, requestTestPairing } from "./test-pairing.js";

class MemoryStore {
  readonly docs = new Map<string, ChannelDoc>();
  readonly sets: string[] = [];
  async get(p: string) {
    return this.docs.get(p) ?? null;
  }
  async set(p: string, doc: ChannelDoc) {
    this.sets.push(p);
    this.docs.set(p, doc);
  }
  async list(collection: string) {
    return [...this.docs.entries()]
      .filter(([p]) => p.startsWith(`${collection}/`))
      .map(([p, doc]) => ({ id: p.split("/").pop()!, doc }));
  }
  async delete(p: string) {
    this.docs.delete(p);
  }
}

const dirs: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "remote-publish-"));
  dirs.push(dir);
  const store = new MemoryStore();
  let now = Date.parse("2026-11-10T03:00:00.000Z");
  const bridge = new RemoteBridge({
    configPath: path.join(dir, "remote.json"),
    projectId: "squeak-test",
    store,
    replier: { lastTurnText: () => null, lastTurnId: () => null, send: vi.fn() } as never,
    snapshot: () => ({ sessions: [], active: [], attention: [], generatedAt: "", codexUsage: null }) as FleetSnapshot,
    macName: "Test Mac",
    now: () => now,
  });
  const payload = openTestChannel(bridge);
  const { publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const x963 = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x!, "base64url"),
    Buffer.from(jwk.y!, "base64url"),
  ]).toString("base64");
  requestTestPairing(bridge, "iphone-1", "iPhone", x963);
  await bridge.tick();
  await bridge.approve("iphone-1");
  return { bridge, store, channel: `channels/${payload.c}`, advance: (ms: number) => (now += ms) };
}

describe("publishing (moved out of remote-bridge.ts)", () => {
  it("writes the sealed state document under the channel for an approved phone", async () => {
    const { bridge, store, channel } = await setup();
    store.sets.length = 0;
    await bridge.tick();
    const written = [...store.docs.keys()].filter((p) => p.startsWith(`${channel}/state/`));
    expect(written.length).toBeGreaterThan(0);
    for (const p of written)
      expect(typeof (store.docs.get(p) as unknown as Record<string, unknown>).box).toBe("string");
  });

  it("a change nudge becomes one publish after the delay, and a second one waits out the minimum gap", async () => {
    const { bridge, store, advance } = await setup();
    vi.useFakeTimers();
    const publish = vi.spyOn(bridge as never, "publish" as never);
    bridge.nudgePublish(CHANGE_PUBLISH_DELAY_MS);
    bridge.nudgePublish(CHANGE_PUBLISH_DELAY_MS);
    await vi.advanceTimersByTimeAsync(CHANGE_PUBLISH_DELAY_MS + 1);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(store.sets.length).toBeGreaterThan(0);
    // The clock the bridge reads says the gap has not passed: the next publish is pushed out, not run.
    bridge.nudgePublish(CHANGE_PUBLISH_DELAY_MS);
    await vi.advanceTimersByTimeAsync(CHANGE_PUBLISH_DELAY_MS + 1);
    expect(publish).toHaveBeenCalledTimes(1);
    advance(CHANGE_PUBLISH_MIN_GAP_MS + 1);
    await vi.advanceTimersByTimeAsync(CHANGE_PUBLISH_MIN_GAP_MS + 1);
    expect(publish).toHaveBeenCalledTimes(2);
    bridge.stop?.();
  });
});
