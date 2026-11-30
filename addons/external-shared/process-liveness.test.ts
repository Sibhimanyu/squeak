import { describe, expect, it } from "vitest";

import { ProcessLivenessObserver, parsePsOutput } from "./process-liveness.js";

describe("parsePsOutput", () => {
  it("keeps only agent processes", () => {
    const processes = parsePsOutput(
      [
        "    1 /sbin/launchd",
        " 4321 /usr/local/bin/claude",
        " 5678 /Users/someone/Library/Application Support/com.conductor.app/bin/codex",
        " 9999 /usr/bin/vim notes.md",
      ].join("\n"),
    );

    expect(processes).toEqual([
      { pid: 4321, agent: "claude", command: "/usr/local/bin/claude" },
      {
        pid: 5678,
        agent: "codex",
        command: "/Users/someone/Library/Application Support/com.conductor.app/bin/codex",
      },
    ]);
  });
});

describe("ProcessLivenessObserver", () => {
  it("joins ps and lsof into one answer", async () => {
    const observer = new ProcessLivenessObserver({
      runPs: async () => " 4321 /usr/local/bin/claude",
      runLsof: async () => "p4321\nn/Users/someone/repo",
    });

    expect(await observer.observe()).toEqual([
      { pid: 4321, agent: "claude", cwd: "/Users/someone/repo", command: "/usr/local/bin/claude" },
    ]);
  });

  it("names a Claude process's session from Claude Code's pid files", async () => {
    const observer = new ProcessLivenessObserver({
      runPs: async () => " 4321 /usr/local/bin/claude\n 99 /usr/local/bin/codex",
      runLsof: async () => "p4321\nn/Users/someone/repo",
      claudeSessions: () => [
        { pid: 4321, sessionId: "s-1" },
        { pid: 99, sessionId: "not-claude" },
      ],
    });
    const seen = await observer.observe();
    expect(seen.find((p) => p.pid === 4321)?.sessionId).toBe("s-1");
    expect(seen.find((p) => p.pid === 99)).not.toHaveProperty("sessionId");
  });

  it("still reports liveness when lsof is unavailable", async () => {
    const observer = new ProcessLivenessObserver({
      runPs: async () => " 4321 /usr/local/bin/claude",
      runLsof: async () => {
        throw new Error("lsof: permission denied");
      },
    });

    const [entry] = await observer.observe();
    expect(entry?.pid).toBe(4321);
    expect(entry?.cwd).toBeNull();
  });

  it("returns nothing rather than throwing when ps fails", async () => {
    const observer = new ProcessLivenessObserver({
      runPs: async () => {
        throw new Error("ps exploded");
      },
      runLsof: async () => "",
    });

    expect(await observer.observe()).toEqual([]);
  });

  it("carries a pid file's status only when its UTC procStart is the process's real start", async () => {
    const make = (procStart: string) =>
      new ProcessLivenessObserver({
        runPs: async () => " 44448 /usr/local/bin/claude",
        runLsof: async () => "p44448\nn/Users/someone/repo",
        runPsStart: async () => " 44448 Wed Nov 11 12:52:36 2026\n 1 Mon Jan  1 00:00:00 2026",
        claudeSessions: () => [{ pid: 44448, sessionId: "s1", status: "idle", procStart }],
      });
    expect((await make("Wed Nov 11 12:52:36 2026").observe())[0]).toMatchObject({
      sessionId: "s1",
      claudeStatus: "idle",
    });
    // A reused pid: the file belongs to an earlier process.
    expect((await make("Tue Nov 10 09:00:00 2026").observe())[0]?.claudeStatus).toBeUndefined();
  });
});
