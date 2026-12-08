import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { Placement } from "../native/placement.js";
import { PondStreams } from "../native/pond-streams.js";
import { PondStreamsSnapshot } from "../native/pond-streams-snapshot.js";
import { NativeStore } from "../native/store.js";
import { WorkspaceManager } from "../native/workspaces.js";
import type { PondStreamWire } from "../shared/shapes.js";
import { HookIngressServer } from "./hook-ingress.js";
import { PondStreamsFeed } from "./pond-streams-feed.js";

import { DEFAULT_LID_ACTIONS } from "../machine/lid-actions.js";
import { awakeRules } from "../machine/power-monitor.js";
import type { AwakeView } from "./runtime.js";
import { buildState } from "./state-test-util.js";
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
    const state = buildState(monitor, { awake: () => view }) as Record<string, unknown>;
    expect(state.awakeRules).toEqual({ lowPowerPercent: 35, endPercent: 8, heat: true });
    expect(state.hotspot).toEqual({ configured: true, ssid: "Phone", enabled: true, onHotspot: false, last: null });
    expect(state.awakeLastEnd).toMatchObject({ reason: "battery" });
    expect(JSON.stringify(state)).not.toMatch(/password/i);
  });

  it("leaves them out for a daemon without them", () => {
    const older: AwakeView = { ...view };
    delete older.rules;
    delete older.hotspot;
    const state = buildState(monitor, { awake: () => older }) as Record<string, unknown>;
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
    buildState({
      snapshot: {
        generatedAt: "2026-10-23T00:00:00.000Z",
        sessions,
        active: sessions,
        attention: [],
        codexUsage: null,
      },
    } as unknown as FleetMonitor) as { active: Record<string, unknown>[] };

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
    const out = buildState({
      snapshot: {
        generatedAt: "2026-10-23T00:00:00.000Z",
        sessions,
        active: sessions,
        attention: [],
        codexUsage: null,
      },
    } as unknown as FleetMonitor) as { active: Record<string, unknown>[] };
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
    return buildState(m, { pondIdOf: pondIdOf as never }) as {
      active: Array<{ key: string; chatStatus: Record<string, unknown>; state: string }>;
      pondStatus?: Record<string, unknown>;
    };
  };

  it("a row last active 25 h ago is not recent; one 1 h ago is", () => {
    vi.useFakeTimers({ now: NOW });
    try {
      const s = stateOf([row("old", { lastActivityAt: hours(25) }), row("new", {})]);
      expect(s.active.find((r) => r.key === "old")!.chatStatus.recent).toBe(false);
      expect(s.active.find((r) => r.key === "new")!.chatStatus).toEqual({
        working: false,
        busy: false,
        turnOpen: false,
        recent: true,
      });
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
      // Ducklings alone leave the Duck itself not working: Ready, with the Duckling counted beside it.
      expect(by("d").chatStatus).toMatchObject({ working: false, busy: true, turnOpen: false, ducklingsRunning: 1 });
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

/** No git in these tests: the background read fails quietly. */
const noGit = async (): Promise<string> => {
  throw new Error("no git");
};

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

describe("/state pondStreams (11.3a)", () => {
  const servers: HookIngressServer[] = [];
  afterEach(async () => {
    while (servers.length) await servers.pop()!.stop();
  });

  function rig() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "state-streams-"));
    const store = new NativeStore(":memory:");
    const project = store.createProject({ name: "demo", rootPath: path.join(dir, "demo"), defaultBranch: "main" });
    const ws = store.createWorkspace({
      projectId: project.id,
      name: "ws",
      path: path.join(dir, "ws"),
      branch: "sq/ws",
    });
    const s = store.createSession({
      cwd: path.join(dir, "demo"),
      agent: "claude",
      model: "m",
      permissionMode: "default",
      title: "Pip",
      workspaceId: null,
    });
    const duck = store.duckForSession(s.id, project.id)!;
    const placement = new Placement({ store, workspaces: new WorkspaceManager({ store, squeakRoot: dir }) });
    // A TTL of 0 so every read is fresh, as the next read sees a membership write.
    const snapshot = new PondStreamsSnapshot({
      store,
      streams: new PondStreams({ store, placement, runGit: noGit }),
      ttlMs: 0,
    });
    return { dir, store, project, ws, duck, placement, snapshot };
  }

  const stateWith = (pondStreams: unknown) =>
    buildState(monitor, { pondStreams: () => pondStreams as never }) as {
      pondStreams: Record<string, PondStreamWire[]>;
    };

  it("lists a Duck under the Stream it joined, and the ETag changes with the membership write", async () => {
    const r = rig();
    const port = await freePort();
    const ingress = new HookIngressServer({
      port,
      tokenPath: path.join(r.dir, "hook-token"),
      onEvent: () => undefined,
      readState: () => stateWith(r.snapshot.read()),
      stateTtlMs: 0,
    });
    await ingress.start();
    servers.push(ingress);
    const url = `http://127.0.0.1:${port}/state`;

    const before = await fetch(url);
    const beforeBody = (await before.json()) as { pondStreams: Record<string, PondStreamWire[]> };
    const stream = (b: typeof beforeBody) => b.pondStreams[r.project.id]!.find((s) => s.id === r.ws.id)!;
    expect(stream(beforeBody).ducks).toEqual([]);

    r.store.joinDuckStream(r.duck.id, r.ws.id);
    const after = await fetch(url, { headers: { "if-none-match": before.headers.get("etag")! } });
    expect(after.status).toBe(200);
    expect(after.headers.get("etag")).not.toBe(before.headers.get("etag"));
    expect(stream((await after.json()) as typeof beforeBody).ducks).toEqual([r.duck.id]);
  });

  it("carries Main first, ids only (no Duck notebook), and leaves the key out when nothing provides it", () => {
    const r = rig();
    r.store.joinDuckStream(r.duck.id, r.ws.id);
    const views = stateWith(r.snapshot.read()).pondStreams[r.project.id]!;
    expect(views.map((v) => v.id)).toEqual(["main", r.ws.id]);
    expect(views[0]).toMatchObject({ main: true, branch: "main", ducks: [] });
    expect(Object.keys(views[1]!).sort()).toEqual(
      [
        "added",
        "aheadOfBase",
        "behindBase",
        "branch",
        "canCleanUp",
        "closedDucks",
        "dirtyFiles",
        "duckList",
        "ducks",
        "hasRow",
        "id",
        "lastActiveAt",
        "main",
        "name",
        "openDucks",
        "path",
        "phase",
        "phaseReason",
        "removed",
        "status",
      ].sort(),
    );
    // Main alone carries the Pond's merged-leftover count.
    expect(views[0]).toHaveProperty("landedLeftovers", 0);
    expect(buildState(monitor)).not.toHaveProperty("pondStreams");
  });

  it("reads a cached snapshot: no store work inside the TTL", () => {
    const r = rig();
    let now = 1_000;
    const calls = vi.spyOn(r.store, "listProjects");
    const cached = new PondStreamsSnapshot({
      store: r.store,
      streams: new PondStreams({ store: r.store, placement: r.placement, runGit: noGit }),
      now: () => now,
    });
    cached.read();
    cached.read();
    now += 700;
    cached.read();
    expect(calls).toHaveBeenCalledTimes(1);
    now += 100;
    cached.read();
    expect(calls).toHaveBeenCalledTimes(2);
    cached.invalidate();
    cached.read();
    expect(calls).toHaveBeenCalledTimes(3);
  });
});

describe("/state railAddons", () => {
  it("lists the add-ons with a rail icon as an additive key, and omits it when nothing provides it", () => {
    const state = buildState(monitor, {
      railAddons: () => [{ id: "cliq", title: "Cliq", ready: false }],
    }) as { railAddons: unknown };
    expect(state.railAddons).toEqual([{ id: "cliq", title: "Cliq", ready: false }]);
    expect(buildState(monitor)).not.toHaveProperty("railAddons");
  });
});

describe("/state pondMemory (10.3)", () => {
  it("carries each Pond's unseen count as an additive key, and omits it when nothing provides it", () => {
    const state = buildState(monitor, { pondMemory: () => ({ p1: { unseen: 2 } }) }) as {
      pondMemory: Record<string, { unseen: number }>;
    };
    expect(state.pondMemory).toEqual({ p1: { unseen: 2 } });
    expect(buildState(monitor)).not.toHaveProperty("pondMemory");
  });
});

describe("/state deskGlance (27.1)", () => {
  type Glance = { mood: string; rooms: Array<{ pondId: string; unread: number; mentions: number }> };

  it("is always present, carries the Rooms the host reported, and reads asleep on an empty fleet", () => {
    const state = buildState(monitor, { roomUnread: () => ({ p1: { unread: 2, mentions: 1 } }) }) as {
      deskGlance: Glance;
    };
    expect(state.deskGlance.rooms).toEqual([{ pondId: "p1", unread: 2, mentions: 1 }]);
    expect(buildState(monitor)).toHaveProperty("deskGlance.rooms", []);
  });

  it("reads offline when the host does not answer", () => {
    const state = buildState(monitor, { hostReachable: () => false }) as { deskGlance: Glance };
    expect(state.deskGlance.mood).toBe("offline");
  });
});

describe("PondStreamsFeed", () => {
  const wire = (id: string): PondStreamWire => ({
    id,
    name: id,
    branch: id,
    main: false,
    ducks: [],
    status: { activity: "idle", working: 0, needsYou: 0 },
    added: 0,
    removed: 0,
    hasRow: true,
    path: null,
    lastActiveAt: 0,
  });

  it("answers at once from the last fetch, refreshes in the background, and survives a host that is down", async () => {
    let now = 0;
    let fail = false;
    let n = 0;
    const feed = new PondStreamsFeed({
      fetch: async () => {
        n += 1;
        if (fail) throw new Error("down");
        return { p: [wire(`s${n}`)] };
      },
      now: () => now,
    });
    expect(feed.read()).toEqual({});
    await new Promise((r) => setTimeout(r, 0));
    now = 100;
    expect(feed.read().p![0]!.id).toBe("s1");
    expect(n).toBe(1);
    now = 1_000;
    fail = true;
    feed.read();
    await new Promise((r) => setTimeout(r, 0));
    expect(feed.read().p![0]!.id).toBe("s1");
  });
});
