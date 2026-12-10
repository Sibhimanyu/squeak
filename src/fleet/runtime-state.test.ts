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
import { DEFAULT_LID_ACTIONS } from "../machine/lid-actions.js";
import { awakeRules } from "../machine/power-monitor.js";
import type { AwakeView } from "./runtime.js";
import { buildState } from "./state-test-util.js";
import type { FleetMonitor } from "./fleet-monitor.js";
import { HandsGrantsReader, interpretGrants } from "./hands-grants.js";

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
});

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
});

// from hands-grants
const granted = {
  status: "result" as const,
  result: { ok: true, accessibility: true, location: "denied", automationTerminal: "notRunning" },
};

describe("hands-grants", () => {
  it("reads the three grants", () => {
    expect(interpretGrants(granted)).toEqual({
      outdated: false,
      accessibility: true,
      location: "denied",
      automationTerminal: "notRunning",
    });
  });

  it("calls an unknown mode, a not-trusted answer and no answer outdated", () => {
    expect(interpretGrants({ status: "result", result: { ok: false, error: "unknown-mode" } })).toEqual({
      outdated: true,
    });
    expect(interpretGrants({ status: "result", result: { ok: false, error: "not-trusted" } })).toEqual({
      outdated: true,
    });
    expect(interpretGrants({ status: "no-result", detail: "no result" })).toEqual({ outdated: true });
  });

  it("runs the grants mode and caches for 2 s", async () => {
    let t = 1000;
    const runner = vi.fn().mockResolvedValue(granted);
    const reader = new HandsGrantsReader("/x/Hands.app", runner, () => t);
    await reader.read();
    t += 1500;
    await reader.read();
    expect(runner).toHaveBeenCalledTimes(1);
    expect(runner).toHaveBeenCalledWith("/x/Hands.app", "grants", {});
    t += 600;
    await reader.read();
    expect(runner).toHaveBeenCalledTimes(2);
  });
});
