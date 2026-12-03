import { describe, expect, it } from "vitest";
import { taskFailureLine, taskFilesLine, taskWords } from "../src/pond/room-copy.js";

describe("Task card words (same as the Mac card)", () => {
  it("paused and plan ready replace the state", () => {
    expect(taskWords({ state: "working", paused: true })).toBe("Paused");
    expect(taskWords({ state: "working", planReady: true })).toBe("Plan ready");
    expect(taskWords({ state: "done", paused: true })).toBe("Done");
  });
  it("failure line", () => {
    const t = { state: "working" as const, failures: 0, needsYou: null };
    expect(taskFailureLine(t)).toBeNull();
    expect(taskFailureLine({ ...t, failures: 1 })).toBe("Failed once");
    expect(taskFailureLine({ ...t, failures: 2 })).toBe("Failed twice");
    expect(taskFailureLine({ ...t, failures: 4 })).toBe("Failed 4 times");
    expect(taskFailureLine({ ...t, failures: 3, needsYou: "It keeps failing" })).toBe("It keeps failing");
    expect(taskFailureLine({ ...t, state: "done", failures: 2 })).toBeNull();
  });
  it("files line", () => {
    expect(taskFilesLine([])).toBeNull();
    expect(taskFilesLine(["a.md"])).toBe("1 file: a.md");
    expect(taskFilesLine(["a", "b", "c", "d", "e"])).toBe("5 files: a, b, c and 2 more");
  });
});
