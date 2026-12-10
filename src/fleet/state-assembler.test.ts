import { describe, expect, it, vi, afterEach, beforeEach } from "vitest";
import { StateAssembler } from "./state-assembler.js";
import { buildSnapshotStages, validateStages, type Stage, type StageHost } from "./snapshot-stages.js";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { DEFAULT_LID_ACTIONS } from "../machine/lid-actions.js";
import { awakeRules } from "../machine/power-monitor.js";
import { createFleetRuntime, type FleetRuntime, type FleetRuntimeOptions } from "./runtime.js";
import type { FleetSession } from "./types.js";
import type { ProjectInference } from "./project-inference.js";

const provider = (name: string, slice: Record<string, unknown>) => ({ name, provide: () => slice });

describe("StateAssembler", () => {
  it("merges slices in provider order; a later key overwrites in place", () => {
    const state = StateAssembler.of([provider("a", { x: 1, y: 2 }), provider("b", { z: 3, x: 9 })]).build();
    expect(JSON.stringify(state)).toBe('{"x":9,"y":2,"z":3}');
  });

  it("reuses a body inside the TTL, rebuilds after it, and keeps the ETag of an identical body", () => {
    let now = 0;
    const onBuilt = vi.fn();
    const assembler = StateAssembler.of([provider("same", { n: "same" })], { now: () => now, onBuilt });
    const first = assembler.entry();
    now = 749;
    expect(assembler.entry()).toBe(first);
    expect(onBuilt).toHaveBeenCalledTimes(1);
    now = 750;
    const second = assembler.entry();
    expect(second).not.toBe(first);
    expect(second.etag).toBe(first.etag);
    expect(onBuilt).toHaveBeenCalledTimes(2);
  });

  it("with a safety net, a clean cache is reused past the TTL; invalidate or the net forces a rebuild", () => {
    let now = 0;
    const read = vi.fn(() => ({ v: 1 }));
    const assembler = StateAssembler.fromReader(read, { now: () => now, staleAfterMs: 3000 });
    assembler.entry();
    now = 2999;
    assembler.entry();
    expect(read).toHaveBeenCalledTimes(1);
    assembler.invalidate();
    now = 3500; // dirty: rebuilt as soon as the TTL allows
    assembler.entry();
    expect(read).toHaveBeenCalledTimes(2);
    now = 3500 + 2999;
    assembler.entry();
    expect(read).toHaveBeenCalledTimes(2);
    now = 3500 + 3000;
    assembler.entry();
    expect(read).toHaveBeenCalledTimes(3);
  });
});

const noop = (): void => undefined;

describe("snapshot-stages", () => {
  it("throws when two dependent stages are reordered", () => {
    const stages: Stage[] = [
      { name: "retire-temp", needs: ["alive"], run: noop },
      { name: "alive", run: noop },
    ];
    expect(() => validateStages(stages)).toThrow(/"retire-temp" needs "alive", which is not an earlier stage/);
  });

  it("keeps liveness before every stage that reads `alive`", () => {
    const stages = buildSnapshotStages({} as StageHost);
    const names = stages.map((stage) => stage.name);
    expect(names.indexOf("alive")).toBeLessThan(names.indexOf("retire-temp"));
    expect(stages.find((stage) => stage.name === "retire-temp")?.needs).toContain("alive");
    expect(stages.find((stage) => stage.name === "hold-terminal-helpers")?.needs).toContain("alive");
  });
});

// from state-characterisation
const NOW = Date.parse("2026-11-30T12:00:00.000Z");

// from state-characterisation
const GOLDEN = path.join(import.meta.dirname, "state-characterisation.golden.json");

// from state-characterisation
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

// from state-characterisation
const session = (key: string, extra: Record<string, unknown> = {}): FleetSession =>
  ({
    key,
    agent: "claude",
    origin: "squeak",
    title: `Chat ${key}`,
    state: "finished",
    repoName: "squeak",
    branch: "main",
    cwd: `/work/${key}`,
    detail: null,
    lastActivityAt: "2026-11-30T11:00:00.000Z",
    contextPercent: 12,
    alive: true,
    git: null,
    costUsd: 0.5,
    hostSessionId: `h-${key}`,
    stateSource: "squeak",
    ...extra,
  }) as unknown as FleetSession;

// from state-characterisation
const working = session("a", { state: "working", lastActivityAt: "2026-11-30T11:59:00.000Z", model: "Opus" });

// from state-characterisation
const asking = session("b", { asks: "Want me to open a PR?" });

// from state-characterisation
const older = session("c", { lastActivityAt: "2026-11-29T09:00:00.000Z", title: "Older" });

// from state-characterisation
const retired = session("d", { retired: true });

// from state-characterisation
const archived = session("e", { archivedAt: "2026-11-28T09:00:00.000Z" });

// from state-characterisation
const codexOne = session("f", {
  agent: "codex",
  origin: "codex",
  hostSessionId: null,
  lastActivityAt: "2026-11-27T09:00:00.000Z",
});

// from state-characterisation
const snapshotOf = (sessions: FleetSession[], active: FleetSession[]) => ({
  generatedAt: "2026-11-30T11:59:59.000Z",
  sessions,
  active,
  attention: active
    .filter((s) => s.asks)
    .map((s) => ({ session: s, kind: "asked_question", score: 5, since: s.lastActivityAt })),
  codexUsage: null,
});

// from state-characterisation
const awakeView = {
  state: null,
  lidReady: true,
  lastEnd: { reason: "battery", at: "2026-11-30T10:00:00.000Z", why: "Battery at 8%" },
  lidActions: DEFAULT_LID_ACTIONS,
  lidClosedNow: false,
  sleepProblem: null,
  rules: awakeRules({ lowPowerPercent: 35, endPercent: 8 }),
  hotspot: { configured: true, ssid: "Phone", enabled: true, onHotspot: false, last: null },
  sendDefault: "queue" as const,
};

// from state-characterisation
const projects = {
  infer: (s: FleetSession) => (s.key === "a" ? { projectId: "p1", projectSource: "directory" } : null),
  warm: async () => undefined,
} as unknown as ProjectInference;

// from state-characterisation
interface Rig {
  runtime: FleetRuntime;
  url: string;
  reads: { stateFields: number };
  fields: { value: Record<string, unknown> };
}

// from state-characterisation
const dirs: string[] = [];

// from state-characterisation
const runtimes: FleetRuntime[] = [];

// from state-characterisation
type RigOptions = {
  [K in "stateFields" | "pondStreams" | "pondMemory" | "cloudHosted" | "projects" | "pondIdOf"]?:
    | FleetRuntimeOptions[K]
    | undefined;
};

// from state-characterisation
async function rig(extra: RigOptions, shape: "empty" | "full"): Promise<Rig> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "state-characterisation-"));
  dirs.push(dir);
  const port = await freePort();
  const reads = { stateFields: 0 };
  const fields = { value: { addonsEnabled: ["conductor"], conductorLinked: true } as Record<string, unknown> };
  const runtime = createFleetRuntime({
    stateDbPath: path.join(dir, "fleet.db"),
    supportDir: dir,
    hookPort: port,
    pollIntervalMs: 60_000,
    activeWindowMs: 60_000,
    idleAfterMs: 60_000,
    contextPressurePercent: 90,
    codexQuotaWarnPercent: 90,
    stateFields: () => {
      reads.stateFields += 1;
      return fields.value;
    },
    ...extra,
  } as FleetRuntimeOptions);
  runtimes.push(runtime);
  const snapshot =
    shape === "empty"
      ? snapshotOf([], [])
      : snapshotOf([working, asking, older, retired, archived, codexOne], [working, asking]);
  vi.spyOn(runtime.monitor, "snapshot", "get").mockImplementation(() => snapshot as never);
  await runtime.ingress.start();
  return { runtime, url: `http://127.0.0.1:${port}/state`, reads, fields };
}

// from state-characterisation
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

// from state-characterisation
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const runtime of runtimes.splice(0)) await runtime.ingress.stop();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

// from state-characterisation
const golden: Record<string, { body: string; etag: string }> = fs.existsSync(GOLDEN)
  ? (JSON.parse(fs.readFileSync(GOLDEN, "utf8")) as Record<string, { body: string; etag: string }>)
  : {};

// from state-characterisation
const recorded: typeof golden = {};

// from state-characterisation
async function pin(name: string, r: Rig): Promise<void> {
  const response = await fetch(r.url);
  const body = await response.text();
  const etag = response.headers.get("etag")!;
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/json");
  expect(response.headers.get("cache-control")).toBe("no-store");
  recorded[name] = { body, etag };
  if (process.env.UPDATE_STATE_GOLDEN) {
    fs.writeFileSync(GOLDEN, `${JSON.stringify({ ...golden, ...recorded }, null, 2)}\n`);
    return;
  }
  expect(body).toBe(golden[name]!.body);
  expect(etag).toBe(golden[name]!.etag);
}

describe("state-characterisation", () => {
  it("a full fleet: chats, projects, ponds, usage, awake, host fields", async () => {
    const r = await rig(
      {
        projects,
        pondIdOf: (s) => (s.key === "a" ? "pond-1" : null),
        cloudHosted: () => ({ signedIn: true, name: "Pat" }),
      },
      "full",
    );
    r.runtime.setCanReply((s) => s.key === "b");
    r.runtime.setClaudeLimits(() => ({ utilization5h: 0.4, resetsAt: "2026-11-30T15:00:00.000Z" }) as never);
    r.runtime.setAwake(() => awakeView as never);
    await pin("full", r);
  });

  it("carries cloud: false when the cloud switch is off, and the hosted view when it is on", async () => {
    const read = async (r: Rig) => ((await (await fetch(r.url)).json()) as { cloud?: unknown }).cloud;
    expect(await read(await rig({ cloudHosted: () => ({ state: "ready" }) }, "empty"))).toEqual({
      hosted: { state: "ready" },
    });
    vi.stubEnv("SQUEAK_CLOUD", "");
    expect(await read(await rig({ cloudHosted: () => ({ state: "ready" }) }, "empty"))).toBe(false);
    vi.unstubAllEnvs();
  });
});
