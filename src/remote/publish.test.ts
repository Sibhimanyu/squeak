import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { ChannelDoc } from "../cloud/store.js";
import type { FleetSnapshot } from "../fleet/fleet-monitor.js";
import { updatePondRoom, type WatchersHost } from "./watchers.js";
import { PHONE_POND_ROOM_CAP, pondRoomDoc } from "./pond-room.js";
import type { RemoteConfig } from "./remote-types.js";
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

describe("the Room watcher", () => {
  const config = { channelId: "c1" } as unknown as RemoteConfig;

  /** A bridge-shaped host with only what the Room watcher reads; the store records what it is asked to write or delete. */
  function fakeHost(over: Record<string, unknown> = {}) {
    const sets: string[] = [];
    const deletes: string[] = [];
    const host = {
      roomOut: null,
      presenceRoom: "pond-1",
      pondsCache: { value: [{ id: "pond-1" }] },
      phoneCaps: [PHONE_POND_ROOM_CAP],
      deps: {
        store: {
          watch: () => () => undefined,
          set: async (p: string) => void sets.push(p),
          delete: async (p: string) => void deletes.push(p),
        },
        native: { roomPage: vi.fn(async () => ({ page: { messages: [], threads: [], tasks: [] }, member: true })) },
      },
      phoneOpen: () => true,
      hasPairedPhone: () => true,
      now: () => 10_000,
      nextSeq: () => 1,
      channel: (_c: unknown, kind: string, id: string) => `channels/c1/${kind}/${id}`,
      sealForPhone: () => "sealed",
      ...over,
    };
    return { host: host as unknown as WatchersHost, sets, deletes };
  }

  describe("watchers (moved out of remote-bridge.ts)", () => {
    it("writes the open pond's Room sealed into live once, and not again while it is unchanged", async () => {
      const { host, sets } = fakeHost();
      await updatePondRoom.call(host, config);
      expect(sets).toEqual([`channels/c1/live/${pondRoomDoc("pond-1")}`]);
      (host as unknown as { roomOut: { readAt: number } }).roomOut.readAt = 0; // the read is due again
      await updatePondRoom.call(host, config);
      expect(sets).toHaveLength(1);
    });

    it("takes the Room back the moment the phone leaves", async () => {
      const { host, sets, deletes } = fakeHost();
      await updatePondRoom.call(host, config);
      expect(sets).toHaveLength(1);
      (host as unknown as { presenceRoom: string | null }).presenceRoom = null;
      await updatePondRoom.call(host, config);
      expect(deletes).toEqual([`channels/c1/live/${pondRoomDoc("pond-1")}`]);
      expect((host as unknown as { roomOut: unknown }).roomOut).toBeNull();
    });
  });
});
