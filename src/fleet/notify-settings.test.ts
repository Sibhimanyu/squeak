import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { shouldPush } from "./attention.js";
import {
  defaultNotifySettings,
  inQuietHours,
  NotifySettingsStore,
  readNotifyChange,
  shouldPushTo,
  type NotifySettings,
} from "./notify-settings.js";
import type { AttentionKind, FleetSession } from "./types.js";
import { withHost } from "./host-fixtures.js";
import { resolveSendMode, SendDefaultStore } from "./send-default.js";

function session(overrides: Partial<FleetSession> = {}): FleetSession {
  return {
    key: "k",
    source: "claude-transcript",
    agent: "claude",
    origin: "terminal",
    sourceId: "s",
    agentSessionId: "s",
    hostSessionId: null,
    cwd: null,
    repoName: null,
    branch: null,
    title: null,
    state: "working",
    detail: null,
    lastActivityAt: "2026-09-20T12:00:00.000Z",
    transcriptPath: null,
    pid: null,
    alive: false,
    stateSource: "transcript",
    contextPercent: null,
    retired: false,
    baseRef: null,
    costUsd: null,
    git: null,
    ...withHost(overrides),
  };
}

const conductor = session({ hostSessionId: "abc", origin: "conductor" });

const terminal = session();

const ALL_KINDS: AttentionKind[] = [
  "blocked_approval",
  "blocked_question",
  "asked_question",
  "stalled",
  "errored",
  "finished_unreviewed",
  "context_pressure",
];

const at = (hour: number, minute = 0) => new Date(2026, 9, 25, hour, minute);

function settings(channel: "telegram" | "cliq", patch: Partial<NotifySettings["telegram"]>): NotifySettings {
  const base = defaultNotifySettings();
  return { ...base, [channel]: { ...base[channel], ...patch } };
}

describe("shouldPushTo defaults", () => {
  it("matches shouldPush for every kind, session and channel", () => {
    const replyableTerminal = session({ alive: true, agentSessionId: "a", transcriptPath: "/t.jsonl" });
    for (const channel of ["telegram", "cliq"] as const) {
      for (const kind of ALL_KINDS) {
        for (const s of [conductor, terminal, replyableTerminal]) {
          expect(shouldPushTo(channel, kind, s, defaultNotifySettings(), at(3))).toBe(shouldPush(kind, s));
        }
      }
    }
  });
});

describe("shouldPushTo switches", () => {
  it("muted stops every kind", () => {
    for (const kind of ALL_KINDS) {
      expect(shouldPushTo("telegram", kind, conductor, settings("telegram", { muted: true }), at(12))).toBe(false);
    }
  });

  it("approval covers both blocked kinds", () => {
    const s = settings("cliq", { approval: false });
    expect(shouldPushTo("cliq", "blocked_approval", conductor, s, at(12))).toBe(false);
    expect(shouldPushTo("cliq", "blocked_question", conductor, s, at(12))).toBe(false);
    expect(shouldPushTo("cliq", "asked_question", conductor, s, at(12))).toBe(true);
  });

  it("question switches its own kind; stalls and finishes never push", () => {
    expect(
      shouldPushTo("telegram", "asked_question", conductor, settings("telegram", { question: false }), at(12)),
    ).toBe(false);
    expect(shouldPushTo("telegram", "stalled", conductor, defaultNotifySettings(), at(12))).toBe(false);
    expect(shouldPushTo("telegram", "looping", conductor, defaultNotifySettings(), at(12))).toBe(false);
    expect(shouldPushTo("telegram", "finished_unreviewed", conductor, defaultNotifySettings(), at(12))).toBe(false);
  });
});

describe("quiet hours", () => {
  const quiet = { from: "22:00", to: "07:00" };

  it("crosses midnight, in local time, from inclusive to exclusive", () => {
    expect(inQuietHours(quiet, at(21, 59))).toBe(false);
    expect(inQuietHours(quiet, at(22, 0))).toBe(true);
    expect(inQuietHours(quiet, at(23, 59))).toBe(true);
    expect(inQuietHours(quiet, at(0, 0))).toBe(true);
    expect(inQuietHours(quiet, at(6, 59))).toBe(true);
    expect(inQuietHours(quiet, at(7, 0))).toBe(false);
    expect(inQuietHours(quiet, at(12, 0))).toBe(false);
  });

  it("holds back questions, never a blocked approval", () => {
    const s = settings("telegram", { quiet });
    expect(shouldPushTo("telegram", "asked_question", conductor, s, at(23))).toBe(false);
    expect(shouldPushTo("telegram", "blocked_approval", conductor, s, at(23))).toBe(true);
    expect(shouldPushTo("telegram", "blocked_question", conductor, s, at(23))).toBe(true);
    expect(shouldPushTo("telegram", "asked_question", conductor, s, at(12))).toBe(true);
    // the other channel has no quiet hours
    expect(shouldPushTo("cliq", "asked_question", conductor, s, at(23))).toBe(true);
  });
});

describe("readNotifyChange and readNotifyRequest", () => {
  it("accepts exactly one known key with its exact type", () => {
    expect(readNotifyChange({ muted: true })).toEqual({ muted: true });
    expect(readNotifyChange({ approval: false })).toEqual({ approval: false });
    expect(readNotifyChange({ finished: "all" })).toEqual({ finished: "all" });
    expect(readNotifyChange({ quiet: { from: "22:00", to: "07:00" } })).toEqual({
      quiet: { from: "22:00", to: "07:00" },
    });
    expect(readNotifyChange({ quiet: null })).toEqual({ quiet: null });
  });
});

describe("NotifySettingsStore", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });
  const file = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "notify-settings-"));
    dirs.push(dir);
    return path.join(dir, "notify-settings.json");
  };

  it("saves one change at a time, 0600, and a new store reads it back", () => {
    const f = file();
    const store = new NotifySettingsStore(f);
    expect(store.apply({ channel: "telegram", change: { finished: "off" } }).ok).toBe(true);
    const out = store.apply({ channel: "cliq", change: { quiet: { from: "22:00", to: "07:00" } } });
    expect(out.ok && out.settings.cliq.quiet).toEqual({ from: "22:00", to: "07:00" });
    expect(fs.statSync(f).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(path.dirname(f))).toEqual(["notify-settings.json"]);
    const again = new NotifySettingsStore(f).settings;
    expect(again.telegram.finished).toBe("off");
    expect(again.telegram.muted).toBe(false);
    expect(again.cliq.quiet).toEqual({ from: "22:00", to: "07:00" });
  });
});

// from send-default
function file(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "send-default-")), "send-default.json");
}

describe("send-default", () => {
  it("defaults to steer for someone who never picked, applies one strict change, and persists it", () => {
    const f = file();
    const store = new SendDefaultStore(f);
    expect(store.mode).toBe("steer");
    expect(store.apply({ mode: "queue" })).toEqual({ ok: true, mode: "queue" });
    expect(new SendDefaultStore(f).mode).toBe("queue");
  });

  it("applies the default only when the send names no mode", () => {
    expect(resolveSendMode(undefined, "steer")).toBe("steer");
    expect(resolveSendMode("queue", "steer")).toBe("queue");
    expect(resolveSendMode("steer", "queue")).toBe("steer");
    expect(resolveSendMode(undefined, undefined)).toBe("steer");
  });
});
