import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NoticeLog } from "../fleet/notice-log.js";
import type { FleetSession } from "../fleet/types.js";
import { Room } from "./room.js";
import { SessionHost } from "./host.js";
import {
  DEFAULT_NOTIFICATION_CHOICES,
  NotificationChoicesStore,
  noticeWanted,
  type NotificationChoices,
} from "./notification-choices.js";
import type { MentionNoticePort } from "./room-notified.js";
import { NativeServer } from "./server.js";
import { NativeStore } from "./store.js";
import { WorkspaceManager } from "./workspaces.js";

// 19.14: per-person notification choices; the daemon drops the notices a person turned off (flag `notificationChoices`).

const savedEnv = { ...process.env };
beforeEach(() => {
  delete process.env.SQUEAK_NOTIFICATION_CHOICES;
  process.env.SQUEAK_ROOM_POST_THREADS = "on";
});
afterEach(() => {
  process.env = { ...savedEnv };
});

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "notif-choices-"));
const choices = (over: Partial<NotificationChoices>): NotificationChoices => ({
  ...DEFAULT_NOTIFICATION_CHOICES,
  ...over,
});

describe("NotificationChoicesStore", () => {
  it("defaults to mentions, Needs you and my Tasks on, any Task off", () => {
    const store = new NotificationChoicesStore(tmp());
    expect(store.get()).toEqual({ mentions: true, needsYou: true, myTasksFinishing: true, anyTaskFinishing: false });
  });

  it("round-trips a patch per person and survives a restart", () => {
    const dir = tmp();
    const store = new NotificationChoicesStore(dir);
    store.set({ mentions: false });
    store.set({ anyTaskFinishing: true }, "asha");
    expect(new NotificationChoicesStore(dir).get()).toEqual(choices({ mentions: false }));
    expect(new NotificationChoicesStore(dir).get("asha")).toEqual(choices({ anyTaskFinishing: true }));
  });

  it("refuses an unknown key or a non-boolean, and keeps what was saved", () => {
    const store = new NotificationChoicesStore(tmp());
    store.set({ needsYou: false });
    expect(() => store.set({ loud: true })).toThrow(/unknown choice: loud/);
    expect(() => store.set({ mentions: "yes" })).toThrow(/must be true or false/);
    expect(() => store.set([true])).toThrow();
    expect(store.get()).toEqual(choices({ needsYou: false }));
  });

  it("reads a damaged file as the defaults", () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, "notification-choices.json"), "{nope");
    expect(new NotificationChoicesStore(dir).get()).toEqual(DEFAULT_NOTIFICATION_CHOICES);
  });

  it("filters unless the flag is turned off", () => {
    const store = new NotificationChoicesStore(tmp());
    expect(store.active()).toEqual(DEFAULT_NOTIFICATION_CHOICES);
    process.env.SQUEAK_NOTIFICATION_CHOICES = "off";
    expect(store.active()).toBeNull();
  });
});

describe("noticeWanted", () => {
  it("maps each kind to its choice; finished needs my Tasks or any Task", () => {
    expect(noticeWanted(choices({ mentions: false }), "mention")).toBe(false);
    expect(noticeWanted(choices({ needsYou: false }), "needs-you")).toBe(false);
    expect(noticeWanted(choices({}), "finished")).toBe(true);
    expect(noticeWanted(choices({ myTasksFinishing: false }), "finished")).toBe(false);
    expect(noticeWanted(choices({ myTasksFinishing: false, anyTaskFinishing: true }), "finished")).toBe(true);
  });
});

const T0 = Date.parse("2026-12-01T10:00:00Z");
const row = (key: string, state: string) =>
  ({
    key,
    agent: "claude",
    origin: "squeak",
    title: key,
    state,
    lastActivityAt: "2026-12-01T10:00:00.000Z",
  }) as unknown as FleetSession;

/** One chat blocks on an approval, another finishes: the two notice kinds a poll can make. */
function runLog(wanted: NotificationChoices | null): string[] {
  const log = new NoticeLog();
  log.setWanted((kind) => !wanted || noticeWanted(wanted, kind));
  log.observe([row("a", "working"), row("b", "working")], T0);
  log.observe([row("a", "awaiting_approval"), row("b", "finished")], T0 + 5000);
  return log.list(T0 + 6000).map((n) => `${n.sessionKey}:${n.kind}`);
}

describe("the notice log under choices", () => {
  it("makes both notices with every choice at its default", () => {
    expect(runLog(DEFAULT_NOTIFICATION_CHOICES).sort()).toEqual(["a:approval", "b:finished"]);
  });

  it("flag off (no choices read) is today's notices exactly", () => {
    expect(runLog(null).sort()).toEqual(["a:approval", "b:finished"]);
  });

  it("drops Needs you notices when that choice is off and keeps the finished one", () => {
    expect(runLog(choices({ needsYou: false }))).toEqual(["b:finished"]);
  });

  it("drops finished notices when my Tasks finishing is off and keeps Needs you", () => {
    expect(runLog(choices({ myTasksFinishing: false }))).toEqual(["a:approval"]);
  });

  it("does not replay a dropped notice when the choice comes back on", () => {
    let on = false;
    const log = new NoticeLog();
    log.setWanted(() => on);
    log.observe([row("a", "working")], T0);
    log.observe([row("a", "awaiting_approval")], T0 + 5000);
    on = true;
    log.observe([row("a", "awaiting_approval")], T0 + 8000);
    expect(log.list(T0 + 9000)).toEqual([]);
  });
});

describe("the Room's mention notice under choices", () => {
  function mentionRig(mentionsWanted: () => boolean) {
    const store = new NativeStore(":memory:");
    const dir = tmp();
    const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
    const notified: number[] = [];
    const port: MentionNoticePort = {
      notifiedUpTo: () => null,
      advance: () => undefined,
      notify: (r) => void notified.push(r.seq),
    };
    const room = new Room({ store, ownerName: () => "Sam", members: () => 2, mentionNotice: port, mentionsWanted });
    const say = () =>
      room.post({
        projectId: project.id,
        author: { kind: "person", id: "u-asha", name: "Asha" },
        kind: "message",
        text: "hi @Sam",
      });
    return { say, notified };
  }
  const settle = () => new Promise((r) => setTimeout(r, 5));

  it("notifies when mentions are wanted and not when they are off", async () => {
    const on = mentionRig(() => true);
    const first = on.say();
    await settle();
    expect(on.notified).toEqual([first.seq]);
    const off = mentionRig(() => false);
    off.say();
    await settle();
    expect(off.notified).toEqual([]);
  });
});

describe("the notification-choices routes", () => {
  it("round-trip, validate (unknown key is 400) and need the token", async () => {
    const dir = tmp();
    const store = new NativeStore(":memory:");
    const tokenPath = path.join(dir, "hook-token");
    const srv = new NativeServer({
      host: new SessionHost({ store } as never),
      store,
      workspaces: new WorkspaceManager({ store, workspacesRoot: path.join(dir, "ws") }),
      tokenPath,
      supportDir: dir,
      port: 0,
      heartbeatMs: 40,
    });
    const port = await srv.start();
    try {
      const token = fs.readFileSync(tokenPath, "utf8").trim();
      const headers = { "x-squeak-token": token, "content-type": "application/json" };
      const url = `http://127.0.0.1:${port}/native/notification-choices`;
      const call = async (method: string, body?: unknown) => {
        const res = await fetch(url, { method, headers, body: body === undefined ? null : JSON.stringify(body) });
        return { status: res.status, body: (await res.json()) as Record<string, unknown> };
      };
      expect((await fetch(url)).status).toBe(401);
      expect(await call("GET")).toEqual({
        status: 200,
        body: { choices: DEFAULT_NOTIFICATION_CHOICES, enabled: true },
      });
      process.env.SQUEAK_NOTIFICATION_CHOICES = "off";
      expect((await call("GET")).body.enabled).toBe(false);
      delete process.env.SQUEAK_NOTIFICATION_CHOICES;
      const put = await call("PUT", { mentions: false });
      expect(put.status).toBe(200);
      expect((await call("GET")).body.choices).toEqual(choices({ mentions: false }));
      expect((await call("PUT", { loud: true })).status).toBe(400);
      expect((await call("PUT", { mentions: "no" })).status).toBe(400);
      expect((await call("GET")).body.choices).toEqual(choices({ mentions: false }));
    } finally {
      await srv.stop();
    }
  });
});
