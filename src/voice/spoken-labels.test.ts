import { describe, expect, it } from "vitest";

import { numberRepeats, spokenWorkspace } from "./spoken-labels.js";

const s = (over: Record<string, unknown> = {}) => ({
  key: "k",
  agent: "claude" as const,
  cwd: "/Users/me/conductor/workspaces/squeak/ushuaia",
  repoName: "squeak",
  branch: "telegram-formatting-and-claude-fixes",
  title: null as string | null,
  ...over,
});

describe("spoken labels", () => {
  it("names a workspace by repository and branch, never the folder", () => {
    const label = spokenWorkspace(s());
    expect(label).toBe("squeak, telegram formatting and claude fixes");
    expect(label).not.toContain("ushuaia");
    expect(label).not.toContain("…");
  });

  it("compares the branch with the workspace's folder, not the subfolder the agent cd'd into", () => {
    const root = "/Users/me/conductor/workspaces/squeak/ushuaia";
    expect(spokenWorkspace(s({ branch: "ushuaia", cwd: `${root}/src/voice`, workspaceRoot: root }))).toBe("squeak");
  });

  it("numbers workspaces that speak alike", () => {
    expect(numberRepeats(["squeak", "blume", "Squeak", "squeak"])).toEqual([
      "squeak",
      "blume",
      "Squeak two",
      "squeak three",
    ]);
  });
});
