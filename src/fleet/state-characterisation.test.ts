import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_LID_ACTIONS } from "../machine/lid-actions.js";
import { awakeRules } from "../machine/power-monitor.js";
import { createFleetRuntime, type FleetRuntime, type FleetRuntimeOptions } from "./runtime.js";
import type { FleetSession } from "./types.js";
import type { ProjectInference } from "./project-inference.js";

/**
 * Characterisation of `GET /state` through `createFleetRuntime` (spec 04, slice 04.7): the exact JSON bytes and ETag
 * for fixed inputs, and the 750 ms cache. Written against the 8-argument `serializeState` and kept unedited while
 * `/state` moves to the `StateAssembler`: it must stay green, so the move changes no byte, key order or ETag.
 * Regenerate the goldens (only for an intended wire change) with `UPDATE_STATE_GOLDEN=1`.
 */

const NOW = Date.parse("2026-11-30T12:00:00.000Z");
const GOLDEN = path.join(import.meta.dirname, "state-characterisation.golden.json");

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

const working = session("a", { state: "working", lastActivityAt: "2026-11-30T11:59:00.000Z", model: "Opus" });
const asking = session("b", { asks: "Want me to open a PR?" });
const older = session("c", { lastActivityAt: "2026-11-29T09:00:00.000Z", title: "Older" });
const retired = session("d", { retired: true });
const archived = session("e", { archivedAt: "2026-11-28T09:00:00.000Z" });
const codexOne = session("f", {
  agent: "codex",
  origin: "codex",
  hostSessionId: null,
  lastActivityAt: "2026-11-27T09:00:00.000Z",
});

const snapshotOf = (sessions: FleetSession[], active: FleetSession[]) => ({
  generatedAt: "2026-11-30T11:59:59.000Z",
  sessions,
  active,
  attention: active
    .filter((s) => s.asks)
    .map((s) => ({ session: s, kind: "asked_question", score: 5, since: s.lastActivityAt })),
  codexUsage: null,
});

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

const projects = {
  infer: (s: FleetSession) => (s.key === "a" ? { projectId: "p1", projectSource: "directory" } : null),
  warm: async () => undefined,
} as unknown as ProjectInference;

interface Rig {
  runtime: FleetRuntime;
  url: string;
  reads: { stateFields: number };
  fields: { value: Record<string, unknown> };
}

const dirs: string[] = [];
const runtimes: FleetRuntime[] = [];

type RigOptions = {
  [K in "stateFields" | "pondStreams" | "pondMemory" | "cloudHosted" | "projects" | "pondIdOf"]?:
    | FleetRuntimeOptions[K]
    | undefined;
};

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

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const runtime of runtimes.splice(0)) await runtime.ingress.stop();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const golden: Record<string, { body: string; etag: string }> = fs.existsSync(GOLDEN)
  ? (JSON.parse(fs.readFileSync(GOLDEN, "utf8")) as Record<string, { body: string; etag: string }>)
  : {};
const recorded: typeof golden = {};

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

describe("/state bytes and ETag", () => {
  it("empty fleet with the add-on fields", async () => {
    await pin("empty-addons", await rig({}, "empty"));
  });

  it("empty fleet, nothing supplied", async () => {
    await pin("empty-bare", await rig({ stateFields: undefined }, "empty"));
  });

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

  it("with pondStreams and pondMemory", async () => {
    const r = await rig(
      {
        pondStreams: () => ({ "pond-1": [{ id: "main", name: "main", main: true }] as never }),
        pondMemory: () => ({ "pond-1": { unseen: 2 } }),
      },
      "full",
    );
    await pin("full-streams-memory", r);
  });

  it("with pondMemory alone", async () => {
    await pin("memory-only", await rig({ pondMemory: () => ({ "pond-1": { unseen: 0 } }) }, "empty"));
  });

  it("with pondStreams alone and no add-on fields", async () => {
    await pin("streams-only", await rig({ stateFields: undefined, pondStreams: () => ({ "pond-1": [] }) }, "empty"));
  });
});

describe("/state cache", () => {
  it("builds once per 750 ms, whoever asks", async () => {
    const r = await rig({}, "full");
    const first = await fetch(r.url);
    const body = await first.text();
    vi.setSystemTime(NOW + 700);
    const second = await fetch(r.url);
    expect(await second.text()).toBe(body);
    expect(r.reads.stateFields).toBe(1);
    vi.setSystemTime(NOW + 800);
    const third = await fetch(r.url);
    await third.text();
    expect(third.headers.get("etag")).toBe(first.headers.get("etag"));
    expect(r.reads.stateFields).toBe(2);
  });

  it("serves a cached body even when the fleet changed inside the window", async () => {
    const r = await rig({}, "empty");
    const first = await fetch(r.url);
    await first.text();
    r.fields.value = { changed: true };
    vi.setSystemTime(NOW + 100);
    const second = await fetch(r.url);
    await second.text();
    expect(second.headers.get("etag")).toBe(first.headers.get("etag"));
  });

  it("moves the ETag when a read after the window differs, and 304s If-None-Match while it holds", async () => {
    const r = await rig({}, "empty");
    const first = await fetch(r.url);
    const etag = first.headers.get("etag")!;
    await first.text();
    vi.setSystemTime(NOW + 800);
    const same = await fetch(r.url, { headers: { "if-none-match": etag } });
    expect(same.status).toBe(304);
    expect(same.headers.get("etag")).toBe(etag);

    r.fields.value = { changed: true };
    vi.setSystemTime(NOW + 1600);
    const moved = await fetch(r.url, { headers: { "if-none-match": etag } });
    expect(moved.status).toBe(200);
    expect(moved.headers.get("etag")).not.toBe(etag);
    expect(JSON.parse(await moved.text())).toMatchObject({ changed: true });
  });

  it("answers a ?wait= straight away with the new body once the ETag moved", async () => {
    const r = await rig({}, "empty");
    const first = await fetch(r.url);
    const etag = first.headers.get("etag")!;
    await first.text();
    r.fields.value = { changed: true };
    vi.setSystemTime(NOW + 800);
    const waited = await fetch(`${r.url}?wait=${etag.replace(/"/g, "")}`);
    expect(waited.status).toBe(200);
    expect(waited.headers.get("etag")).not.toBe(etag);
  });

  it("warms projects after a build, not after a cached read", async () => {
    const warm = vi.fn(async () => undefined);
    const r = await rig({ projects: { infer: () => null, warm } as unknown as ProjectInference }, "full");
    await (await fetch(r.url)).text();
    await (await fetch(r.url)).text();
    expect(warm).toHaveBeenCalledTimes(1);
  });
});
