import { describe, expect, it, vi } from "vitest";

import { dropPondRoom, updatePondRoom, type WatchersHost } from "./watchers.js";
import { PHONE_POND_ROOM_CAP, pondRoomDoc } from "./pond-room.js";
import type { RemoteConfig } from "./remote-types.js";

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

  it("writes nothing for a phone without the Room capability", async () => {
    const { host, sets } = fakeHost({ phoneCaps: [] });
    await updatePondRoom.call(host, config);
    expect(sets).toHaveLength(0);
  });

  it("dropPondRoom deletes a published Room and forgets it", async () => {
    const { host, deletes } = fakeHost({ roomOut: { pond: "pond-1", readAt: 0, last: "{}" } });
    dropPondRoom.call(host, config);
    await Promise.resolve();
    expect(deletes).toEqual([`channels/c1/live/${pondRoomDoc("pond-1")}`]);
    expect((host as unknown as { roomOut: unknown }).roomOut).toBeNull();
  });
});
