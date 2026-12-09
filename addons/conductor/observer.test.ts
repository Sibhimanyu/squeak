import { describe, expect, it } from "vitest";
import type { FleetRegistrySessionRef, ConductorRegistryAdapter } from "./registry.js";
import { ConductorObserver } from "./observer.js";
import { type BackgroundTask } from "../../src/fleet/background-work.js";
import { applyHookEvents, mergeObservations } from "../../src/fleet/merge.js";
import type { HookEvent, ObservedSession } from "../../src/fleet/types.js";
import { resolveWaiting } from "./waiting-resolve.js";
import { withHost } from "../../src/fleet/host-fixtures.js";

const NOW = Date.parse("2026-09-22T04:15:00.000Z");

function row(overrides: Partial<FleetRegistrySessionRef> = {}): FleetRegistrySessionRef {
  return {
    id: "session-1",
    workspaceId: "workspace-1",
    status: "idle",
    agentType: "acp",
    model: null,
    permissionMode: null,
    title: "Test",
    claudeSessionId: null,
    updatedAt: new Date(NOW - 3 * 60_000).toISOString(),
    lastUserMessageAt: new Date(NOW - 5 * 60_000).toISOString(),
    directoryName: "test",
    branch: "test",
    repositoryName: "repo",
    contextUsedPercent: null,
    isCompacting: null,
    derivedStatus: "in-progress",
    manualStatus: null,
    workspaceState: "ready",
    workspacePath: "/tmp/test",
    defaultBranch: "main",
    // Asked five minutes ago, answered four minutes ago.
    lastTurnEndedAt: new Date(NOW - 4 * 60_000).toISOString(),
    lastTurnOutcome: "success",
    ...overrides,
  };
}

function observe(rows: FleetRegistrySessionRef[]) {
  const registry = { listFleetSessions: () => rows } as unknown as ConductorRegistryAdapter;
  return new ConductorObserver(registry, { now: () => NOW }).observe();
}

describe("ConductorObserver", () => {
  it("reports a recently idle session that ran as finished", () => {
    const [session] = observe([row()]);
    expect(session?.state).toBe("finished");
  });

  it("reports a chat the user never spoke in as idle, not finished", () => {
    // A brand-new chat is idle with a fresh updated_at; without this guard
    // every new chat pushes a bogus "done".
    const [session] = observe([row({ lastUserMessageAt: null })]);
    expect(session?.state).toBe("idle");
  });

  it("reports a chat still running background work as working, not finished", () => {
    // Seen on a real machine: nine background workers, each reporting in
    // started a short turn that wrote an ordinary turn end, and Conductor
    // showed the chat as `waiting` in between. Read as idle-with-a-fresh-turn-
    // end, every one of them pushed "done".
    const [session] = observe([row({ status: "waiting" })]);
    expect(session?.state).toBe("working");
  });

  it("does not call a chat finished just because its row was touched", () => {
    // Conductor's trigger bumps updated_at on any write. A chat last answered
    // on Sep 17 was touched today along with two others in the same second.
    const [session] = observe([
      row({
        updatedAt: new Date(NOW - 10_000).toISOString(),
        lastUserMessageAt: "2026-09-17T06:16:00.000Z",
        lastTurnEndedAt: "2026-09-17T06:16:32.494Z",
      }),
    ]);
    expect(session?.state).toBe("idle");
    // And its activity is timed by content, so it does not look fresh either.
    expect(session?.lastActivityAt).toBe("2026-09-17T06:16:32.494Z");
  });

  it("reports a turn that failed straight away as an error, not a finish", () => {
    // Seen on a real machine: message sent, `error` row a second later,
    // status back to idle — and the duck celebrated a completion.
    const [session] = observe([
      row({
        lastUserMessageAt: new Date(NOW - 6_000).toISOString(),
        lastTurnEndedAt: new Date(NOW - 5_000).toISOString(),
        lastTurnOutcome: "failed",
      }),
    ]);
    expect(session?.state).toBe("error");
  });

  it("maps a working chat with an unanswered question to awaiting_input, carrying the question", () => {
    const [session] = observe([row({ status: "working", pendingQuestion: "Which database? [A / B]" })]);
    expect(session?.state).toBe("awaiting_input");
    expect(session?.detail).toBe("Which database? [A / B]");
  });
});

describe("a finished shell, a subagent, no transcript", () => {
  const NOW = Date.parse("2026-10-24T12:00:00.000Z");
  const ago = (ms: number) => new Date(NOW - ms).toISOString();

  function observed(overrides: Partial<ObservedSession> & Pick<ObservedSession, "key" | "source">): ObservedSession {
    return {
      agent: "claude",
      origin: "unknown",
      sourceId: "s",
      agentSessionId: "agent-1",
      hostSessionId: null,
      cwd: "/w",
      repoName: null,
      branch: null,
      title: "t",
      state: "idle",
      detail: null,
      lastActivityAt: ago(0),
      transcriptPath: null,
      contextPercent: null,
      retired: false,
      baseRef: null,
      costUsd: null,
      ...withHost(overrides),
    };
  }

  function waitingSession(transcriptPath: string | null = "/t.jsonl") {
    const [session] = mergeObservations([
      observed({ key: "c", source: "conductor", state: "working", hostWaiting: true, lastActivityAt: ago(5000) }),
      ...(transcriptPath
        ? [
            observed({
              key: "t",
              source: "claude-transcript",
              state: "finished",
              transcriptPath,
              lastActivityAt: ago(9000),
            }),
          ]
        : []),
    ]);
    return session!;
  }

  function task(kind: BackgroundTask["kind"], startedAgo: number, status: BackgroundTask["status"] = "running") {
    return { id: `${kind}${startedAgo}`, kind, label: "x", background: true, status, startedAt: ago(startedAgo) };
  }

  describe("resolveWaiting", () => {
    it("finishes a chat whose only background work is an old shell, and lets the Stop hook through", () => {
      const resolved = resolveWaiting(waitingSession(), [task("shell", 5 * 60_000)], NOW);
      expect(resolved.state).toBe("finished");
      const hook: HookEvent = { sessionId: "agent-1", event: "Stop", receivedAt: ago(0) } as HookEvent;
      expect(applyHookEvents([resolved], new Map([["agent-1", hook]]))[0]?.state).toBe("finished");
    });

    it("stays working while a subagent runs beside the shell", () => {
      const tasks = [task("shell", 5 * 60_000), task("agent", 5 * 60_000)];
      expect(resolveWaiting(waitingSession(), tasks, NOW).state).toBe("working");
    });

    it("stays working with no transcript", () => {
      expect(resolveWaiting(waitingSession(null), [task("shell", 5 * 60_000)], NOW).state).toBe("working");
    });
  });
});
