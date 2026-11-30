import { describe, expect, it } from "vitest";

import { toClaudeCliModel } from "./claude-model.js";

describe("toClaudeCliModel", () => {
  it("maps picker aliases to CLI catalog ids", () => {
    expect(toClaudeCliModel("opus-5-1m")).toBe("claude-opus-5[1m]");
    expect(toClaudeCliModel("fable-5-1")).toBe("claude-fable-5-1");
  });
  it("passes catalog ids through and drops empty or unknown aliases", () => {
    expect(toClaudeCliModel(" claude-opus-5 ")).toBe("claude-opus-5");
    expect(toClaudeCliModel(null)).toBeNull();
    expect(toClaudeCliModel("  ")).toBeNull();
    expect(toClaudeCliModel("gpt-5")).toBeNull();
  });
});
