import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

import { classifyCommand, parseLsofOutput } from "./process-table.js";

describe("classifyCommand", () => {
  it("matches the executable, not the arguments", () => {
    expect(classifyCommand("/usr/local/bin/claude --resume abc")).toBe("claude");
    expect(classifyCommand("codex exec 'fix the tests'")).toBe("codex");
    // A command that merely mentions an agent is not an agent.
    expect(classifyCommand("grep -r claude /Users/someone/codex-notes")).toBeNull();
    expect(classifyCommand("/Applications/Cursor.app/Contents/MacOS/Cursor")).toBeNull();
  });

  it("recognises the Conductor-managed binaries", () => {
    expect(
      classifyCommand(
        "/Users/someone/Library/Application Support/com.conductor.app/agent-binaries/claude/2.1.274/claude",
      ),
    ).toBe("claude");
  });
});

describe("parseLsofOutput", () => {
  it("pairs each pid with its working directory", () => {
    const cwds = parseLsofOutput(["p4321", "n/Users/someone/repo", "p5678", "n/Users/someone/other"].join("\n"));

    expect(cwds.get(4321)).toBe("/Users/someone/repo");
    expect(cwds.get(5678)).toBe("/Users/someone/other");
  });
});

describe("merge.ts", () => {
  it("types LiveAgentProcess from core's process-table, not from an observer", () => {
    const source = fs.readFileSync(path.join(import.meta.dirname, "merge.ts"), "utf8");
    expect(source).toMatch(/import type \{ LiveAgentProcess \} from "\.\/process-table\.js";/);
  });
});
