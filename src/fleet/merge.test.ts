import { describe, expect, it } from "vitest";

import { applyHookEvents, applyLiveness, mergeObservations } from "./merge.js";
import type { HookEvent, ObservedSession } from "./types.js";
import { withHost } from "./host-fixtures.js";

function observed(overrides: Partial<ObservedSession> & Pick<ObservedSession, "key" | "source">): ObservedSession {
  return {
    agent: "claude",
    origin: "unknown",
    sourceId: "s",
    agentSessionId: "agent-1",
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
    ...withHost(overrides),
  };
}

describe("mergeObservations", () => {
  it("joins a Conductor row and its transcript into one session", () => {
    const merged = mergeObservations([
      observed({
        key: "conductor:c1",
        source: "conductor",
        sourceId: "c1",
        hostSessionId: "c1",
        origin: "conductor",
        repoName: "squeak",
        branch: "ushuaia",
        title: "Build the radar",
        state: "working",
        lastActivityAt: "2026-09-20T12:00:05.000Z",
      }),
      observed({
        key: "claude-transcript:agent-1",
        source: "claude-transcript",
        sourceId: "agent-1",
        // All a transcript can say: something drove it through the SDK.
        origin: "sdk",
        cwd: "/Users/someone/repo",
        state: "finished",
        detail: "Done.",
      }),
    ]);

    expect(merged).toHaveLength(1);
    expect(merged[0]?.origin).toBe("conductor");
    expect(merged[0]?.hostSessionId).toBe("c1");
    expect(merged[0]?.repoName).toBe("squeak");
    expect(merged[0]?.cwd).toBe("/Users/someone/repo");
    // Conductor's row is newer, so its status wins over transcript inference.
    expect(merged[0]?.state).toBe("working");
    expect(merged[0]?.stateSource).toBe("host");
  });

  it("lets a fresher transcript override a stale Conductor status", () => {
    const merged = mergeObservations([
      observed({
        key: "conductor:c1",
        source: "conductor",
        hostSessionId: "c1",
        state: "working",
        lastActivityAt: "2026-09-20T12:00:00.000Z",
      }),
      observed({
        key: "claude-transcript:agent-1",
        source: "claude-transcript",
        state: "finished",
        lastActivityAt: "2026-09-20T12:05:00.000Z",
      }),
    ]);

    expect(merged[0]?.state).toBe("finished");
    expect(merged[0]?.lastActivityAt).toBe("2026-09-20T12:05:00.000Z");
  });

  it("keeps a session Conductor never saw", () => {
    const merged = mergeObservations([
      observed({
        key: "claude-transcript:agent-9",
        source: "claude-transcript",
        agentSessionId: "agent-9",
        origin: "terminal",
        state: "working",
      }),
    ]);

    expect(merged).toHaveLength(1);
    expect(merged[0]?.hostSessionId).toBeNull();
    expect(merged[0]?.origin).toBe("terminal");
  });
});

function hookEvent(overrides: Partial<HookEvent> = {}): HookEvent {
  return {
    agent: "claude",
    event: "Notification",
    sessionId: "agent-1",
    cwd: null,
    transcriptPath: null,
    message: "Claude needs your permission to use Bash",
    toolName: null,
    receivedAt: "2026-09-20T12:10:00.000Z",
    ...overrides,
  };
}

describe("applyHookEvents", () => {
  it("promotes a polled session to blocked when a hook says so", () => {
    const sessions = mergeObservations([observed({ key: "k", source: "claude-transcript", state: "working" })]);
    const applied = applyHookEvents(sessions, new Map([["agent-1", hookEvent()]]));

    expect(applied[0]?.state).toBe("awaiting_approval");
    expect(applied[0]?.stateSource).toBe("hook");
    expect(applied[0]?.detail).toContain("permission");
  });

  it("ignores a hook report older than what polling already found", () => {
    const sessions = mergeObservations([
      observed({ key: "k", source: "claude-transcript", state: "working", lastActivityAt: "2026-09-20T12:30:00.000Z" }),
    ]);
    const applied = applyHookEvents(sessions, new Map([["agent-1", hookEvent({ event: "Stop" })]]));

    expect(applied[0]?.state).toBe("working");
  });

  it("ignores Stop while Conductor says the chat is still working, but not a blocked state", () => {
    // Stop fires at the end of every turn, including those a background task
    // starts by itself; only Conductor knows whether the chat is done.
    const sessions = mergeObservations([
      observed({ key: "conductor:c1", source: "conductor", hostSessionId: "c1", state: "working" }),
    ]);

    expect(applyHookEvents(sessions, new Map([["agent-1", hookEvent({ event: "Stop" })]]))[0]?.state).toBe("working");
    expect(applyHookEvents(sessions, new Map([["agent-1", hookEvent()]]))[0]?.state).toBe("awaiting_approval");
  });

  it("clears a blocked state when PostToolUse or PermissionDenied arrives after the approval was answered", () => {
    const sessions = mergeObservations([
      observed({ key: "k", source: "claude-transcript", state: "awaiting_approval" }),
    ]);
    for (const event of ["PostToolUse", "PermissionDenied"] as const) {
      const applied = applyHookEvents(sessions, new Map([["agent-1", hookEvent({ event, message: null })]]));
      expect(applied[0]?.state).toBe("working");
    }
  });
});

describe("applyLiveness", () => {
  it("marks a session alive when a process shares its working directory", () => {
    const sessions = mergeObservations([
      observed({ key: "k", source: "claude-transcript", cwd: "/Users/someone/repo" }),
    ]);
    const applied = applyLiveness(sessions, [
      { pid: 4321, agent: "claude", cwd: "/Users/someone/repo", command: "claude" },
    ]);

    expect(applied[0]?.alive).toBe(true);
    expect(applied[0]?.pid).toBe(4321);
  });

  it("does not lend one process to two sessions in the same directory", () => {
    const sessions = mergeObservations([
      observed({
        key: "old",
        source: "claude-transcript",
        agentSessionId: "old",
        cwd: "/Users/someone/repo",
        lastActivityAt: "2026-09-20T11:00:00.000Z",
      }),
      observed({
        key: "new",
        source: "claude-transcript",
        agentSessionId: "new",
        cwd: "/Users/someone/repo",
        lastActivityAt: "2026-09-20T12:00:00.000Z",
      }),
    ]);
    const applied = applyLiveness(sessions, [
      { pid: 1, agent: "claude", cwd: "/Users/someone/repo", command: "claude" },
    ]);

    // The more recently active session gets the process.
    expect(applied.find((session) => session.key === "new")?.alive).toBe(true);
    expect(applied.find((session) => session.key === "old")?.alive).toBe(false);
  });
});

describe("applyLiveness with Claude's own status", () => {
  const terminal = (state: ObservedSession["state"]) =>
    mergeObservations([
      observed({ key: "k", source: "claude-transcript", origin: "terminal", agentSessionId: "a1", cwd: "/r", state }),
    ]);
  const proc = (claudeStatus: "idle" | "busy" | "waiting") => ({
    pid: 1,
    agent: "claude" as const,
    cwd: "/r",
    command: "claude",
    sessionId: "a1",
    claudeStatus,
  });

  it("an idle pid file beats a transcript that still reads working", () => {
    expect(applyLiveness(terminal("working"), [proc("idle")])[0]?.state).toBe("idle");
  });
});

describe("mergeObservations with a Squeak-native chat", () => {
  const native = (overrides: Partial<ObservedSession> = {}) =>
    observed({
      key: "squeak-native:n1",
      source: "squeak-native",
      sourceId: "n1",
      origin: "squeak",
      repoName: "squeak",
      branch: "oslo",
      title: "Native chat",
      state: "awaiting_approval",
      detail: "Bash: rm -rf build",
      nativeRequest: { id: "r1", kind: "tool", summary: "Bash: rm -rf build" },
      lastActivityAt: "2026-09-20T12:00:00.000Z",
      ...overrides,
    });
  const transcript = (overrides: Partial<ObservedSession> = {}) =>
    observed({
      key: "claude-transcript:agent-1",
      source: "claude-transcript",
      origin: "sdk",
      cwd: "/Users/someone/repo",
      repoName: "repo",
      state: "finished",
      detail: "Done.",
      transcriptPath: "/t/agent-1.jsonl",
      lastActivityAt: "2026-09-20T12:05:00.000Z",
      waitingOn: "model",
      waitingSince: "2026-09-20T12:05:00.000Z",
      ...overrides,
    });

  it("joins the transcript by agent session id, keeps the native key and origin, and lets its row decide the state", () => {
    const [session, ...rest] = mergeObservations([transcript(), native()]);
    expect(rest).toEqual([]);
    expect(session).toMatchObject({
      key: "squeak-native:n1",
      origin: "squeak",
      state: "awaiting_approval",
      stateSource: "squeak",
      detail: "Bash: rm -rf build",
      repoName: "squeak",
      branch: "oslo",
      transcriptPath: "/t/agent-1.jsonl",
      nativeRequest: { id: "r1" },
      waitingOn: "model",
      hostSessionId: null,
    });
  });
});

describe("source rules", () => {
  const rules = { label: "Other", authoritative: { precedence: 5, graceMs: 60_000 }, actionable: true };
  const host = (overrides: Partial<ObservedSession> = {}) =>
    observed({
      key: "codex-rollout:h",
      source: "codex-rollout",
      origin: "ide",
      hostId: "other",
      hostSessionId: "h1",
      hostWorkspaceId: "w1",
      rules,
      state: "working",
      lastActivityAt: "2026-09-20T12:00:00.000Z",
      ...overrides,
    });
  const transcript = (overrides: Partial<ObservedSession> = {}) =>
    observed({
      key: "claude-transcript:t",
      source: "claude-transcript",
      origin: "terminal",
      state: "idle",
      lastActivityAt: "2026-09-20T12:00:30.000Z",
      ...overrides,
    });

  it("lets any source that declares itself authoritative own the state, with its declared grace", () => {
    const [session] = mergeObservations([transcript({ state: "finished" }), host()]);
    expect(session?.state).toBe("working");
    expect(session?.hostId).toBe("other");
    expect(session?.hostSessionId).toBe("h1");
    expect(session?.hostWorkspaceId).toBe("w1");
    expect(session?.rules).toBe(rules);
    expect(session?.origin).toBe("ide");
  });
});
