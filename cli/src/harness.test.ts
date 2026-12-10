import { describe, expect, it } from "vitest";
import { detectHarness } from "./harness.js";

describe("detectHarness", () => {
  it("knows each agent from its own variables", () => {
    expect(detectHarness({ CLAUDECODE: "1" })).toBe("claude-code");
    expect(detectHarness({ CLAUDE_CODE_ENTRYPOINT: "cli" })).toBe("claude-code");
    expect(detectHarness({ CODEX_SANDBOX: "seatbelt" })).toBe("codex");
    expect(detectHarness({ CURSOR_TRACE_ID: "x" })).toBe("cursor");
    expect(detectHarness({ GEMINI_CLI: "1" })).toBe("gemini-cli");
    expect(detectHarness({ PATH: "/bin" })).toBe("unknown");
  });

  it("calls Claude Code that is running in an editor terminal Claude Code, not the editor", () => {
    expect(detectHarness({ CURSOR_TRACE_ID: "x", CLAUDECODE: "1" })).toBe("claude-code");
  });

  it("does not take a globally set CODEX_HOME for a Codex session", () => {
    expect(detectHarness({ CODEX_HOME: "/home/x/.codex" })).toBe("unknown");
  });
});
