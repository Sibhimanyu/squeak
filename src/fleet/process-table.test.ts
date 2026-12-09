import { describe, expect, it } from "vitest";
import { classifyCommand, parseLsofOutput } from "./process-table.js";
import { applySpawnNesting, findParentAgentPid, parsePsTree, retireTempRuns } from "./spawn-parents.js";
import { mergeObservations } from "./merge.js";
import type { FleetSession, ObservedSession } from "./types.js";
import { withHost } from "./host-fixtures.js";

describe("classifyCommand", () => {
  it("matches the executable, not the arguments", () => {
    expect(classifyCommand("/usr/local/bin/claude --resume abc")).toBe("claude");
    expect(classifyCommand("codex exec 'fix the tests'")).toBe("codex");
    // A command that merely mentions an agent is not an agent.
    expect(classifyCommand("grep -r claude /Users/someone/codex-notes")).toBeNull();
    expect(classifyCommand("/Applications/Cursor.app/Contents/MacOS/Cursor")).toBeNull();
  });
});

describe("parseLsofOutput", () => {
  it("pairs each pid with its working directory", () => {
    const cwds = parseLsofOutput(["p4321", "n/Users/someone/repo", "p5678", "n/Users/someone/other"].join("\n"));

    expect(cwds.get(4321)).toBe("/Users/someone/repo");
    expect(cwds.get(5678)).toBe("/Users/someone/other");
  });
});

// from spawn-parents
function obs(o: Partial<ObservedSession> & Pick<ObservedSession, "key" | "source">): ObservedSession {
  return {
    agent: "claude",
    origin: "unknown",
    sourceId: "s",
    agentSessionId: "a",
    hostSessionId: null,
    cwd: null,
    repoName: null,
    branch: null,
    title: null,
    state: "idle",
    detail: null,
    lastActivityAt: "2026-09-20T12:00:00.000Z",
    transcriptPath: null,
    contextPercent: null,
    retired: false,
    baseRef: null,
    costUsd: null,
    ...withHost(o),
  };
}

// from spawn-parents
function merged(list: ObservedSession[]): FleetSession[] {
  return mergeObservations(list);
}

// from spawn-parents
const parentRows = (): ObservedSession[] => [
  obs({
    key: "conductor:p",
    source: "conductor",
    hostSessionId: "p",
    origin: "conductor",
    agentSessionId: "parent",
    cwd: "/ws/squeak/ushuaia",
    repoName: "squeak",
    branch: "ushuaia",
    baseRef: "origin/master",
  }),
];

const PS = `
1 0 /sbin/launchd
100 1 zsh
200 100 /Users/x/.local/bin/claude
300 200 node smoke.js
400 300 /bin/sh -c claude -p hi
500 400 /Users/x/.local/bin/claude -p hi
600 500 sh -c hook.sh
`;

describe("spawn-parents", () => {
  const rows = parsePsTree(PS);
  const child = obs({
    key: "claude-transcript:c",
    source: "claude-transcript",
    origin: "sdk",
    agentSessionId: "child",
    cwd: "/tmp/squeak-smoke/sandbox2",
    repoName: "sandbox2",
    title: "smoke",
  });
  const base = (o: Partial<FleetSession> = {}): FleetSession => ({
    ...merged([
      obs({
        key: "codex-rollout:t",
        source: "codex-rollout",
        agent: "codex",
        origin: "ide",
        agentSessionId: "t",
        cwd: "/tmp/squeak-spike/codex/sandbox",
        state: "finished",
      }),
    ])[0]!,
    ...withHost(o),
  });
  const run = (o: Partial<FleetSession> = {}, parent: string | null = null) =>
    retireTempRuns([base(o)], () => parent)[0]!.retired;

  it("finds the parent agent through node, sh and zsh layers", () => {
    expect(findParentAgentPid(rows, 600)).toBe(200);
    expect(findParentAgentPid(rows, 500)).toBe(200);
  });

  it("nests the child under the parent's repo and branch, keeping its own identity", () => {
    const out = applySpawnNesting(merged([...parentRows(), child]), {
      parentCwdOf: (id) => (id === "child" ? "/ws/squeak/ushuaia" : null),
      hideStray: true,
    });
    const c = out.find((s) => s.key === "claude-transcript:c")!;
    expect(c.repoName).toBe("squeak");
    expect(c.branch).toBe("ushuaia");
    expect(c.baseRef).toBe("origin/master");
    expect(c.title).toBe("smoke");
    expect(c.hostSessionId).toBeNull();
  });

  it("retires a finished, dead, parentless run under a temp root", () => {
    expect(run()).toBe(true);
    expect(run({ cwd: "/private/tmp/squeak-spike/claude/sandbox", origin: "sdk", agent: "claude" })).toBe(true);
    expect(run({ cwd: "/var/folders/ab/T/x" })).toBe(true);
    expect(run({ cwd: "/private/var/folders/ab/T/x" })).toBe(true);
    expect(run({ cwd: "/tmp", state: "idle" })).toBe(true);
  });
});
