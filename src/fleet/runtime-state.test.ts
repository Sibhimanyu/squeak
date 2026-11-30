import { describe, expect, it, vi } from "vitest";

import { DEFAULT_LID_ACTIONS } from "./lid-actions.js";
import { awakeRules } from "./power-monitor.js";
import { serializeState, type AwakeView } from "./runtime.js";
import type { FleetMonitor } from "./fleet-monitor.js";

const monitor = {
  snapshot: { generatedAt: "2026-10-23T00:00:00.000Z", sessions: [], active: [], attention: [], codexUsage: null },
} as unknown as FleetMonitor;

const view: AwakeView = {
  state: null,
  lidReady: true,
  lastEnd: { reason: "battery", at: "2026-10-23T00:00:00.000Z", why: "Battery at 8%" },
  lidActions: DEFAULT_LID_ACTIONS,
  lidClosedNow: false,
  sleepProblem: null,
  rules: awakeRules({ lowPowerPercent: 35, endPercent: 8 }),
  hotspot: { configured: true, ssid: "Phone", enabled: true, onHotspot: false, last: null },
};

describe("/state awake fields", () => {
  it("carries the effective safety rules and the hotspot's name and status", () => {
    const state = serializeState(monitor, null, null, view) as Record<string, unknown>;
    expect(state.awakeRules).toEqual({ lowPowerPercent: 35, endPercent: 8, heat: true });
    expect(state.hotspot).toEqual({ configured: true, ssid: "Phone", enabled: true, onHotspot: false, last: null });
    expect(state.awakeLastEnd).toMatchObject({ reason: "battery" });
    expect(JSON.stringify(state)).not.toMatch(/password/i);
  });

  it("leaves them out for a daemon without them", () => {
    const older: AwakeView = { ...view };
    delete older.rules;
    delete older.hotspot;
    const state = serializeState(monitor, null, null, older) as Record<string, unknown>;
    expect(state).not.toHaveProperty("awakeRules");
    expect(state).not.toHaveProperty("hotspot");
  });

  it("normalizes thresholds that would end a session before Low Power Mode could help", () => {
    expect(awakeRules({ lowPowerPercent: 5, endPercent: 10 })).toEqual({
      lowPowerPercent: 11,
      endPercent: 10,
      heat: true,
    });
  });
});

describe("/state hostWaiting and its conductorWaiting alias", () => {
  const session = (key: string, extra: Record<string, unknown>) => ({
    key,
    agent: "claude",
    origin: "conductor",
    title: key,
    state: "working",
    lastActivityAt: "2026-10-23T00:00:00.000Z",
    ...extra,
  });
  const stateOf = (sessions: unknown[]) =>
    serializeState(
      {
        snapshot: {
          generatedAt: "2026-10-23T00:00:00.000Z",
          sessions,
          active: sessions,
          attention: [],
          codexUsage: null,
        },
      } as unknown as FleetMonitor,
      null,
      null,
      null,
    ) as { active: Record<string, unknown>[] };

  it("is sent only for a working chat its host calls waiting, under both names", () => {
    const out = stateOf([
      session("a", { hostWaiting: true }),
      session("b", {}),
      session("c", { hostWaiting: true, state: "finished" }),
    ]).active;
    expect(out[0]).toHaveProperty("hostWaiting", true);
    expect(out[0]).toHaveProperty("conductorWaiting", true);
    for (const row of [out[1], out[2]]) {
      expect(row).not.toHaveProperty("hostWaiting");
      expect(row).not.toHaveProperty("conductorWaiting");
    }
  });

  it("sends the host's session and workspace ids under both the host* and conductor* names (06.1a)", () => {
    const out = stateOf([
      session("a", { hostSessionId: "h1", hostWorkspaceId: "w1" }),
      session("b", { hostSessionId: null }),
    ]).active;
    expect(out[0]).toMatchObject({
      hostSessionId: "h1",
      conductorSessionId: "h1",
      hostWorkspaceId: "w1",
      conductorWorkspaceId: "w1",
    });
    expect(out[1]).toMatchObject({
      hostSessionId: null,
      conductorSessionId: null,
      hostWorkspaceId: null,
      conductorWorkspaceId: null,
    });
  });
});

describe("/state duck fields", () => {
  it("carries duckId, duckName, duckClosed and onMain from a native chat's session (live shape)", () => {
    const sessions = [
      {
        key: "squeak-native:d7d89252-31b6-4f65-9c77-74f46c6ea5aa",
        agent: "claude",
        origin: "squeak",
        title: "Rebuild and Improve Website Content",
        branch: "rethink-presence",
        duckId: "b661a98c-97be-4b39-8a02-4287efbf2c10",
        duckName: "Rebuild and Improve Website Content",
        duckClosed: true,
        onMain: true,
        state: "working",
        lastActivityAt: "2026-10-23T00:00:00.000Z",
      },
      {
        key: "plain",
        agent: "claude",
        origin: "conductor",
        title: "p",
        state: "working",
        lastActivityAt: "2026-10-23T00:00:00.000Z",
      },
    ];
    const out = serializeState(
      {
        snapshot: {
          generatedAt: "2026-10-23T00:00:00.000Z",
          sessions,
          active: sessions,
          attention: [],
          codexUsage: null,
        },
      } as unknown as FleetMonitor,
      null,
      null,
      null,
    ) as { active: Record<string, unknown>[] };
    expect(out.active[0]).toMatchObject({
      duckId: "b661a98c-97be-4b39-8a02-4287efbf2c10",
      duckName: "Rebuild and Improve Website Content",
      duckClosed: true,
      onMain: true,
      branch: "rethink-presence",
    });
    expect(out.active[1]).not.toHaveProperty("duckId");
  });
});

describe("/state chatStatus (01.4)", () => {
  const NOW = Date.parse("2026-11-30T12:00:00.000Z");
  const hours = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
  const row = (key: string, extra: Record<string, unknown>) => ({
    key,
    agent: "claude",
    origin: "squeak",
    title: key,
    state: "finished",
    lastActivityAt: hours(1),
    ...extra,
  });
  const stateOf = (active: unknown[], pondIdOf?: (s: { key: string }) => string | null) => {
    const m = {
      snapshot: { generatedAt: "t", sessions: active, active, attention: [], codexUsage: null },
    } as unknown as FleetMonitor;
    return serializeState(m, null, null, null, undefined, undefined, null, pondIdOf as never) as {
      active: Array<{ key: string; chatStatus: Record<string, unknown>; state: string }>;
      pondStatus?: Record<string, unknown>;
    };
  };

  it("a row last active 25 h ago is not recent; one 1 h ago is", () => {
    vi.useFakeTimers({ now: NOW });
    try {
      const s = stateOf([row("old", { lastActivityAt: hours(25) }), row("new", {})]);
      expect(s.active.find((r) => r.key === "old")!.chatStatus.recent).toBe(false);
      expect(s.active.find((r) => r.key === "new")!.chatStatus).toEqual({ working: false, busy: false, recent: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("carries working, needsYou and the running Ducklings; the old fields stay", () => {
    vi.useFakeTimers({ now: NOW });
    try {
      const s = stateOf([
        row("w", { state: "working" }),
        row("a", { state: "awaiting_approval" }),
        row("d", { ducklings: { running: 1, items: [] } }),
        row("q", { asks: "ok?" }),
      ]);
      const by = (k: string) => s.active.find((r) => r.key === k)!;
      expect(by("w").chatStatus).toMatchObject({ working: true, busy: true });
      expect(by("a").chatStatus.needsYou).toMatchObject({ reason: "approval" });
      expect(by("d").chatStatus).toMatchObject({ working: true, busy: true });
      expect(by("q").chatStatus.needsYou).toMatchObject({ reason: "question" });
      expect(by("w").state).toBe("working");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a stalled turn needs you", () => {
    vi.useFakeTimers({ now: NOW });
    try {
      const s = stateOf([
        row("s", { origin: "terminal", state: "working", waitingOn: "model", waitingSince: hours(1) }),
      ]);
      expect(s.active[0]!.chatStatus.needsYou).toMatchObject({ reason: "stalled" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("each Pond in pondStatus has a rollup", () => {
    const s = stateOf([row("a", { state: "working" }), row("b", {})], () => "p1");
    expect(s.pondStatus).toEqual({ p1: { activity: "working", working: 1, needsYou: 0 } });
  });
});
