// One announcer per Need, wired: the daemon reads the Pond's Cliq binding from the host's database, so a mirrored Pond's
// Need is announced by its channel ask card and gets no Cliq DM; an unmirrored (or paused) Pond still gets the DM.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";

import { defaultNotifySettings, shouldPushRoomMomentTo } from "../fleet/notify-settings.js";
import { RoomMomentNotifier, type RoomMomentPort, type RoomMomentSink } from "../fleet/room-moments.js";
import { MirrorStore } from "../mirror/mirror-store.js";
import type { RoomMoments } from "../native/room-moments.js";
import { cliqChannelMirrored } from "./pond-view.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const NOW = Date.now();

function rig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "channel-mirrored-"));
  dirs.push(dir);
  const db = new Database(path.join(dir, "native.db"));
  const store = new MirrorStore(db as never);
  const pushed: string[] = [];
  const port: RoomMomentPort = {
    listProjects: async () => [{ id: "p1", name: "Shop" }],
    roomMoments: async (): Promise<RoomMoments> => ({
      pond: "Shop",
      latestSeq: 5,
      asks: [],
      blocked: [],
      approvals: [],
      needs: [
        {
          id: "t1",
          requestId: "r1",
          kind: "question",
          title: "Ship",
          duck: "Maple",
          text: "Which db?",
          updatedAt: NOW,
        },
      ],
    }),
    actTask: async () => undefined,
  };
  const settings = defaultNotifySettings();
  const sink = (channel: "telegram" | "cliq"): RoomMomentSink => ({
    channel,
    allowed: (kind) => shouldPushRoomMomentTo(channel, kind, settings, NOW),
    push: async () => void pushed.push(channel),
  });
  const mirrored = cliqChannelMirrored(dir);
  const notifier = new RoomMomentNotifier({
    port,
    sinks: [sink("telegram"), sink("cliq")],
    file: path.join(dir, "room-moments.json"),
    now: () => NOW,
    channelMirrored: (pondId, channel) => channel === "cliq" && mirrored(pondId),
  });
  return { store, notifier, pushed, mirrored, db };
}

describe("a Pond with a Cliq channel binding", () => {
  it("gets no Cliq DM for a Need (the channel's ask card announces it); Telegram still does", async () => {
    const t = rig();
    t.store.setBinding({ pondId: "p1", platform: "cliq", target: "squeakshop|CT_1", enabled: true });
    expect(t.mirrored("p1")).toBe(true);
    await t.notifier.pollOnce();
    expect(t.pushed).toEqual(["telegram"]);
  });

  it("still gets the Cliq DM when it has no binding, or the binding is paused", async () => {
    const none = rig();
    expect(none.mirrored("p1")).toBe(false);
    await none.notifier.pollOnce();
    expect(none.pushed).toEqual(["telegram", "cliq"]);

    const paused = rig();
    paused.store.setBinding({ pondId: "p1", platform: "cliq", target: "squeakshop|CT_1", enabled: false });
    expect(paused.mirrored("p1")).toBe(false);
    await paused.notifier.pollOnce();
    expect(paused.pushed).toEqual(["telegram", "cliq"]);
  });

  it("reads a binding made after the daemon started, with no restart; no database means not mirrored", () => {
    const t = rig();
    expect(t.mirrored("p1")).toBe(false);
    t.store.setBinding({ pondId: "p1", platform: "cliq", target: "squeakshop|CT_1", enabled: true });
    expect(t.mirrored("p1")).toBe(true);
    expect(t.mirrored("other")).toBe(false);
    expect(cliqChannelMirrored(path.join(os.tmpdir(), "no-such-support-dir"))("p1")).toBe(false);
  });
});
