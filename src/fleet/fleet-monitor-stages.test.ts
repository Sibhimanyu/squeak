import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { FleetMonitor, type FleetMonitorDependencies } from "./fleet-monitor.js";
import { FleetStore } from "./fleet-store.js";
import type { FleetDucklings, FleetSession, HookEvent, ObservedSession } from "./types.js";
import type { FleetObserver } from "../addons.js";
import type { GitState } from "./git-state.js";
import { withHost } from "./host-fixtures.js";

/**
 * Characterisation of `FleetMonitor.buildSnapshot` (slice 05.14): one fixed fixture that exercises every stage's
 * observable effect, pinned as a snapshot that must read the same before and after the stages were declared.
 */

const stores: FleetStore[] = [];
const dirs: string[] = [];

afterEach(() => {
  while (stores.length > 0) stores.pop()?.close();
  while (dirs.length > 0) fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
});

const NOW = "2026-09-20T12:00:00.000Z";

function observed(overrides: Partial<ObservedSession> = {}): ObservedSession {
  return {
    key: "claude-transcript:abc",
    source: "claude-transcript",
    agent: "claude",
    origin: "terminal",
    sourceId: "abc",
    agentSessionId: "abc",
    hostSessionId: null,
    cwd: "/Users/someone/repo",
    repoName: "repo",
    branch: "main",
    title: null,
    state: "working",
    detail: null,
    lastActivityAt: "2026-09-20T11:59:00.000Z",
    transcriptPath: null,
    contextPercent: null,
    retired: false,
    baseRef: null,
    costUsd: null,
    ...withHost(overrides),
  };
}

const gitState: GitState = {
  branch: "feature",
  filesChanged: 2,
  insertions: 10,
  deletions: 3,
  untracked: 1,
  ahead: 1,
  behind: 0,
  hasUpstream: true,
  aheadOfBase: 1,
} as GitState;

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-stages-"));
  dirs.push(dir);
  const store = new FleetStore(path.join(dir, "bridge.db"));
  store.init();
  stores.push(store);

  const hostRows = [
    // The host's row and the terminal transcript of the same chat merge into one.
    observed({
      key: "conductor:h1",
      source: "conductor",
      origin: "conductor",
      sourceId: "h1",
      agentSessionId: "dup",
      hostSessionId: "h1",
      state: "idle",
      title: "host title",
      cwd: "/Users/someone/repo-a",
      lastActivityAt: "2026-09-20T11:58:00.000Z",
    }),
  ];
  const hostObserver: FleetObserver = {
    source: "conductor",
    hostId: "conductor",
    observe: () => hostRows,
    resolve: (session: FleetSession) => (session.hostId === "conductor" ? { ...session, detail: "resolved" } : session),
  };
  const claudeRows = [
    observed({
      key: "claude-transcript:dup",
      sourceId: "dup",
      agentSessionId: "dup",
      cwd: "/Users/someone/repo-a",
      state: "working",
      lastActivityAt: "2026-09-20T11:59:30.000Z",
    }),
    // Needs a hook event to ask for approval, and a git read to carry its working tree.
    observed({
      key: "claude-transcript:git",
      sourceId: "git",
      agentSessionId: "git",
      cwd: "/Users/someone/repo-b",
      branch: "HEAD",
      state: "working",
      transcriptPath: "/nonexistent/git.jsonl",
      lastActivityAt: "2026-09-20T11:59:50.000Z",
    }),
    // A throwaway run in a temp folder with no live process: retired.
    observed({
      key: "claude-transcript:tmp",
      sourceId: "tmp",
      agentSessionId: "tmp",
      origin: "unknown" as ObservedSession["origin"],
      cwd: "/tmp/spike-1",
      state: "idle",
      lastActivityAt: "2026-09-20T11:50:00.000Z",
    }),
    // The same, but a live process owns it: `alive` is set before retireTemp looks, so it stays.
    observed({
      key: "claude-transcript:tmpalive",
      sourceId: "tmpalive",
      agentSessionId: "tmpalive",
      origin: "unknown" as ObservedSession["origin"],
      cwd: "/tmp/spike-2",
      state: "idle",
      lastActivityAt: "2026-09-20T11:51:00.000Z",
    }),
    // A finished chat whose last message ends on a question.
    observed({
      key: "claude-transcript:asks",
      sourceId: "asks",
      agentSessionId: "asks",
      cwd: "/Users/someone/repo-c",
      state: "finished",
      lastActivityAt: "2026-09-20T11:55:00.000Z",
    }),
  ];
  const nativeRows = [
    observed({
      key: "squeak-native:n1",
      source: "squeak-native",
      origin: "squeak",
      sourceId: "n1",
      agentSessionId: "n1",
      cwd: "/Users/someone/repo-d",
      state: "idle",
      lastActivityAt: "2026-09-20T11:57:00.000Z",
    }),
  ];
  const ducklings = new Map<string, FleetDucklings>([["n1", { running: 0, items: [] }]]);
  const gitReads: string[][] = [];
  const annotated: string[][] = [];

  const deps: FleetMonitorDependencies = {
    store,
    observers: () => [hostObserver],
    claude: { observe: () => claudeRows } as unknown as FleetMonitorDependencies["claude"],
    codex: { observe: () => [] } as unknown as FleetMonitorDependencies["codex"],
    native: { observe: () => nativeRows } as unknown as FleetMonitorDependencies["native"],
    liveness: {
      observe: async () => [{ pid: 4242, agent: "claude" as const, cwd: "/tmp/spike-2", command: "claude" }],
    },
    archived: { apply: (sessions: FleetSession[]) => sessions.filter((s) => s.key !== "claude-transcript:gone") } as never,
    spawnParents: { parentCwdOf: () => null } as never,
    git: {
      read: async (targets: Array<{ dir: string }>) => {
        gitReads.push(targets.map((t) => t.dir));
        return new Map<string, GitState>([["/Users/someone/repo-b", gitState]]);
      },
    } as never,
    claudeCost: { read: (_path: string, current: number | null) => current ?? 1.5 } as never,
    annotator: {
      annotate: (sessions: FleetSession[]) => {
        annotated.push(sessions.map((s) => s.key));
        return sessions;
      },
    },
    lastMessage: (session) => (session.key === "claude-transcript:asks" ? "Which way?\n\nA) Deploy now\nB) Wait" : null),
  };
  const monitor = new FleetMonitor(deps, { now: () => Date.parse(NOW) });
  monitor.setNativeDucklingsSource(async () => ducklings);
  const pushes: unknown[] = [];
  monitor.onPush((items) => pushes.push(items.map((i) => [i.kind, i.session.key])));
  const hook: HookEvent = {
    agent: "claude",
    event: "Notification",
    sessionId: "git",
    cwd: null,
    transcriptPath: null,
    message: "Claude needs your permission to use Bash",
    toolName: null,
    receivedAt: NOW,
  };
  monitor.ingestHookEvent(hook);
  return { monitor, gitReads, annotated, pushes };
}

describe("FleetMonitor snapshot pipeline (characterisation)", () => {
  it("builds the exact snapshot from the fixture", async () => {
    const { monitor, gitReads, annotated, pushes } = fixture();
    const snapshot = await monitor.refresh();
    expect({ snapshot, gitReads, annotated, pushes }).toMatchSnapshot();
  });

  it("shows the effect of each ordering requirement", async () => {
    const { monitor } = fixture();
    const { sessions } = await monitor.refresh();
    const byKey = new Map(sessions.map((s) => [s.key, s]));
    // alive (liveness) before retireTemp: the temp run with a process stays, the one without retires.
    expect(byKey.get("claude-transcript:tmpalive")?.alive).toBe(true);
    expect(byKey.get("claude-transcript:tmpalive")?.retired).toBe(false);
    expect(byKey.get("claude-transcript:tmp")?.retired).toBe(true);
    // Duplicates merged; claimed host row wins and was settled by its observer.
    expect(sessions.filter((s) => s.agentSessionId === "dup")).toHaveLength(1);
    // Git state and cost attach to the active rows only, after attention.
    expect(byKey.get("claude-transcript:git")?.git).toBeTruthy();
    expect(byKey.get("claude-transcript:asks")?.asks).toBe("Which way?");
  });
});
