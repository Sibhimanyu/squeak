import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";

import { MirrorStore } from "../mirror/mirror-store.js";
import { CLIQ_PLATFORM } from "./cliq-mirror.js";
import { CliqPondViews } from "./pond-view.js";
import type { MirrorOutcome } from "./mirror-setup.js";

const WEBHOOK = "https://cliq.zoho.in/api/v2/bots/squeakbot/message?zapikey=KEY123";
const POND = "pond-1";
const FIXTURES = path.join(import.meta.dirname, "../../macos/Tests/SqueakMacCoreTests/Fixtures/cliq-pond");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function rig(opts: { env?: boolean; bind?: () => MirrorOutcome; repair?: () => MirrorOutcome } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pond-view-"));
  dirs.push(dir);
  const envPath = path.join(dir, ".env");
  fs.writeFileSync(
    envPath,
    opts.env === false
      ? ""
      : `SQUEAK_CLIQ_WEBHOOK_URL=${WEBHOOK}\nSQUEAK_CLIQ_RELAY_SECRET=${"s".repeat(64)}\nSQUEAK_CLIQ_OWNER_ID=9001\n`,
  );
  const db = new Database(path.join(dir, "native.db"));
  const store = new MirrorStore(db as never);
  const calls: string[] = [];
  const views = new CliqPondViews({
    envPath,
    supportDir: dir,
    mirrorSetup: {
      bind: async (id) => {
        calls.push(`bind ${id}`);
        const outcome = opts.bind?.() ?? { ok: true, message: "made" };
        if (outcome.ok)
          store.setBinding({ pondId: id, platform: CLIQ_PLATFORM, target: "squeakpond1|CT_1", enabled: true });
        return outcome;
      },
      repair: async (id) => {
        calls.push(`repair ${id}`);
        const outcome = opts.repair?.() ?? { ok: true, message: "Fixed." };
        if (outcome.ok)
          fs.writeFileSync(
            path.join(dir, "cliq-mirror-state.json"),
            JSON.stringify({ seen: { CT_1: "2026-12-08T09:05:00.000Z" }, threads: { CT_1: true } }),
          );
        return outcome;
      },
      unbind: async (id) => {
        calls.push(`unbind ${id}`);
        store.removeBinding(id, CLIQ_PLATFORM);
        return { ok: true, message: "Stopped" };
      },
    },
  });
  return { dir, db, store, views, calls };
}

/** A linked Pond with fixed times, so the view is the same every run. */
function link(h: ReturnType<typeof rig>, extra: { enabled?: boolean; waiting?: number; seen?: boolean } = {}) {
  h.store.setBinding({
    pondId: POND,
    platform: CLIQ_PLATFORM,
    target: "squeakpond1|CT_1",
    enabled: extra.enabled ?? true,
  });
  h.store.setMessage(CLIQ_PLATFORM, POND, "post-1", "ext-1");
  h.db.prepare(`UPDATE mirror_message SET created_at = '2026-12-08 09:30:00'`).run();
  for (let i = 0; i < (extra.waiting ?? 0); i++) {
    h.store.outboxEnqueue(
      { platform: CLIQ_PLATFORM, pondId: POND, postId: `q${i}`, op: "post", as: "line", msg: "{}" },
      0,
      null,
    );
  }
  fs.writeFileSync(
    path.join(h.dir, "cliq-mirror-state.json"),
    JSON.stringify({ seen: extra.seen === false ? {} : { CT_1: "2026-12-08T09:00:00.000Z" }, threads: { CT_1: true } }),
  );
}

function fixture(name: string, value: unknown): void {
  const file = path.join(FIXTURES, `${name}.json`);
  if (process.env.UPDATE_FIXTURES === "1") {
    fs.mkdirSync(FIXTURES, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
  }
  expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual(JSON.parse(JSON.stringify(value)));
}

describe("a Pond's Cliq view", () => {
  it("says setup is not done until the webhook, owner and secret are saved, and links nothing", () => {
    const h = rig({ env: false });
    const v = h.views.view(POND);
    expect(v).toMatchObject({ setupDone: false, linked: false, channelName: null, openUrl: null, error: null });
    expect(h.views.started()).toBe(false);
    fixture("setup-not-done", v);
  });

  it("is set up but not linked for a Pond with no binding", () => {
    const h = rig();
    const v = h.views.view(POND);
    expect(v).toMatchObject({ setupDone: true, linked: false, paused: false, waitingToSend: 0, lastSyncAt: null });
    expect(h.views.started()).toBe(true);
    fixture("not-linked", v);
  });

  it("shows a linked Pond's channel, link, bot, threads, last sync and queued sends", () => {
    const h = rig();
    link(h, { waiting: 2 });
    const v = h.views.view(POND);
    expect(v).toMatchObject({
      linked: true,
      paused: false,
      channelName: "squeakpond1",
      openUrl: "https://cliq.zoho.in/channels/squeakpond1",
      botInChannel: true,
      threadsOn: true,
      lastSyncAt: "2026-12-08T09:30:00.000Z",
      waitingToSend: 2,
    });
    // The key in the webhook never reaches the view.
    expect(JSON.stringify(v)).not.toContain("KEY123");
    fixture("linked", v);
  });

  it("shows the channel by its name in Cliq and keeps Cliq's own unique name (it may carry a letter Cliq added)", () => {
    const h = rig();
    h.db.exec(`CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT)`);
    h.db.prepare(`INSERT INTO projects (id, name) VALUES (?, ?)`).run(POND, "StuTalk");
    link(h);
    h.store.setBinding({ pondId: POND, platform: CLIQ_PLATFORM, target: "squeakstutalkj|CT_1", enabled: true });
    const v = h.views.view(POND);
    expect(v).toMatchObject({
      channelName: "squeakstutalkj",
      channelTitle: "Squeak StuTalk",
      openUrl: "https://cliq.zoho.in/channels/squeakstutalkj",
    });
  });

  it("does not count another Pond's queued sends or a bot that was never heard", () => {
    const h = rig();
    link(h, { seen: false });
    h.store.outboxEnqueue(
      { platform: CLIQ_PLATFORM, pondId: "other", postId: "x", op: "post", as: "line", msg: "{}" },
      0,
      null,
    );
    const v = h.views.view(POND);
    expect(v.waitingToSend).toBe(0);
    expect(v.botInChannel).toBe(false);
  });

  it("offers Fix on the bot and threads rows only while they are not ok, and Fix answers the repaired view", async () => {
    const h = rig();
    link(h, { seen: false });
    fs.writeFileSync(
      path.join(h.dir, "cliq-mirror-state.json"),
      JSON.stringify({ seen: {}, threads: { CT_1: false } }),
    );
    const before = h.views.view(POND);
    expect(before.status.filter((r) => !r.ok && r.repair).map((r) => r.id)).toEqual(["bot", "threads"]);
    expect(before.status.find((r) => r.id === "queue")?.repair).toBe(false);
    const after = await h.views.repair(POND);
    expect(h.calls).toEqual([`repair ${POND}`]);
    expect(after).toMatchObject({ botInChannel: true, threadsOn: true, error: null });
    expect(after.status.every((r) => r.ok)).toBe(true);
  });

  it("a repair Cliq refuses keeps the view and says why", async () => {
    const h = rig({ repair: () => ({ ok: false, reason: "Cliq would not add the bot." }) });
    link(h, { seen: false });
    const v = await h.views.repair(POND);
    expect(v).toMatchObject({ botInChannel: false, error: "Cliq would not add the bot." });
  });

  it("pauses and resumes by the binding's enabled flag, keeping the channel", async () => {
    const h = rig();
    link(h);
    const paused = await h.views.pause(POND, true);
    expect(paused).toMatchObject({ linked: true, paused: true, channelName: "squeakpond1", error: null });
    expect(h.store.enabledBindings(POND)).toEqual([]);
    fixture("paused", paused);
    const resumed = await h.views.pause(POND, false);
    expect(resumed.paused).toBe(false);
    expect(h.store.enabledBindings(POND)).toHaveLength(1);
  });

  it("refuses to pause a Pond that is not linked, in plain words", async () => {
    const h = rig();
    expect(await h.views.pause(POND, true)).toMatchObject({ linked: false, error: "That Pond is not linked." });
  });

  it("links through the wizard's own path and answers the new view", async () => {
    const h = rig();
    const v = await h.views.link(POND);
    expect(h.calls).toEqual([`bind ${POND}`]);
    expect(v).toMatchObject({ linked: true, channelName: "squeakpond1", error: null });
  });

  it("carries the daemon's sentence when linking fails, and clears it on the next action", async () => {
    let fail = true;
    const h = rig({
      bind: () =>
        fail ? { ok: false, reason: "Cliq could not be reached. Press Check." } : { ok: true, message: "made" },
    });
    const failed = await h.views.link(POND);
    expect(failed).toMatchObject({ linked: false, error: "Cliq could not be reached. Press Check." });
    // Read again: the failure stays until the person acts again.
    expect(h.views.view(POND).error).toBe("Cliq could not be reached. Press Check.");
    fixture("error", failed);
    fail = false;
    expect((await h.views.link(POND)).error).toBeNull();
  });

  it("unlinks through the wizard's own path; the Cliq channel is not touched", async () => {
    const h = rig();
    link(h);
    const v = await h.views.unlink(POND);
    expect(h.calls).toEqual([`unbind ${POND}`]);
    expect(v.linked).toBe(false);
  });

  it("answers an empty Pond id and a missing database without throwing", () => {
    const h = rig();
    expect(h.views.view("")).toMatchObject({ linked: false });
    fs.rmSync(path.join(h.dir, "native.db"));
    expect(h.views.view(POND)).toMatchObject({ linked: false, setupDone: true });
  });
});
