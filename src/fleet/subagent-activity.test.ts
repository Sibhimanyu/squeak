import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { SubagentActivityReader, TASK_ID_PATTERN } from "./subagent-activity.js";
import { CodexSubagentReader } from "./codex-subagents.js";
import { backgroundTasks } from "./background-work.js";
import { parseJsonLines, readTailLines } from "./observers/tail.js";

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "subagent");
const parent = path.join(fixtures, "session-1.jsonl");
const NOW = Date.parse("2026-01-01T10:01:00.000Z");
const A = "a1b2c3d4e5f607182";

describe("agentId on a background task", () => {
  const tasks = backgroundTasks(parseJsonLines(readTailLines(parent)), NOW);

  it("comes from toolUseResult.agentId for an async launch and for a finished foreground agent", () => {
    expect(tasks.find((task) => task.id === "toolu_AAAAAAAA1")?.agentId).toBe(A);
    const foreground = tasks.find((task) => task.id === "toolu_BBBBBBBB2");
    expect(foreground?.agentId).toBe("b9c8d7e6f5a403921");
    expect(foreground?.status).toBe("done");
  });
});

describe("SubagentActivityReader", () => {
  const reader = new SubagentActivityReader();

  it("returns the subagent's steps as the main feed would, labels only", () => {
    const read = reader.read(parent, "toolu_AAAAAAAA1", NOW)!;
    expect(read.agentId).toBe(A);
    expect(read.status).toBe("running");
    expect(read.available).toBe(true);
    expect(read.steps.map((step) => [step.kind, step.text])).toEqual([
      ["thinking", "Looking at which tests matter."],
      ["tool", "Read radar.test.ts"],
      ["note", "Found two slow suites."],
      ["tool", "Run the tests"],
    ]);
    expect(JSON.stringify(read)).not.toContain("rm -rf");
    expect(JSON.stringify(read)).not.toContain("SECRET PROMPT");
  });

  it("resolves an agent through its meta file when the launch result names none", () => {
    const read = reader.read(parent, "toolu_CCCCCCCC3", NOW)!;
    expect(read.agentId).toBe("c0ffee1234567890a");
    expect(read.steps.map((step) => step.text)).toEqual(["Search for “TODO”"]);
  });

  it("reports an ended foreground agent as done with its steps", () => {
    const read = reader.read(parent, "toolu_BBBBBBBB2", NOW)!;
    expect(read.status).toBe("done");
    expect(read.steps.map((step) => step.text)).toEqual(["Checked."]);
  });

  it("is null for an unknown or malformed task id", () => {
    expect(reader.read(parent, "toolu_unknownxx", NOW)).toBeNull();
    expect(reader.read(parent, "../../etc/passwd", NOW)).toBeNull();
    expect(TASK_ID_PATTERN.test("toolu_01UF9fXzUsPhhQYSesfD4GZv")).toBe(true);
  });
});

const codexRoots: string[] = [];
afterEach(() => {
  for (const root of codexRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const CODEX_PARENT = "01a18166-2cdf-74b1-86e6-6ef822f65b06";
const CODEX_NOW = Date.parse("2026-10-29T06:00:00Z");

function rolloutLine(timestamp: string, type: string, payload: Record<string, unknown>): string {
  return JSON.stringify({ timestamp, type, payload });
}

function codexSetup(): { root: string; parent: string; child: (id: string, name: string, lines: string[]) => string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-subagents-"));
  codexRoots.push(root);
  const dir = path.join(root, "sessions", "2026", "10", "29");
  fs.mkdirSync(dir, { recursive: true });
  const parent = path.join(dir, `rollout-2026-10-29T05-00-00-${CODEX_PARENT}.jsonl`);
  fs.writeFileSync(
    parent,
    `${rolloutLine("2026-10-29T05:00:00Z", "session_meta", { id: CODEX_PARENT, session_id: CODEX_PARENT, cwd: "/w", originator: "codex_sdk_ts", source: "exec" })}\n`,
  );
  const child = (id: string, name: string, lines: string[]): string => {
    const file = path.join(dir, `rollout-2026-10-29T05-30-00-${id}.jsonl`);
    const meta = rolloutLine("2026-10-29T05:30:00Z", "session_meta", {
      id,
      session_id: CODEX_PARENT,
      parent_thread_id: CODEX_PARENT,
      timestamp: "2026-10-29T05:30:00.000Z",
      source: { subagent: { thread_spawn: { parent_thread_id: CODEX_PARENT, depth: 1, agent_path: `/root/${name}` } } },
    });
    fs.writeFileSync(file, `${[meta, ...lines].join("\n")}\n`);
    fs.utimesSync(file, CODEX_NOW / 1000 - 60, CODEX_NOW / 1000 - 60);
    return file;
  };
  return { root, parent, child };
}

describe("a Codex chat's subagents", () => {
  it("lists each child rollout by its parent, running or done, named from its task", () => {
    const { parent, child } = codexSetup();
    child("01a1862e-aaaa-7000-8000-000000000001", "popover_redesign", [
      rolloutLine("2026-10-29T05:30:01Z", "event_msg", { type: "task_started" }),
    ]);
    child("01a1862e-aaaa-7000-8000-000000000002", "web_copy", [
      rolloutLine("2026-10-29T05:30:01Z", "event_msg", { type: "task_started" }),
      rolloutLine("2026-10-29T05:58:00Z", "event_msg", {
        type: "task_complete",
        last_agent_message: "Released it.\n\nDone.",
      }),
    ]);
    const tasks = new CodexSubagentReader().tasks(parent, CODEX_NOW);
    expect(tasks.map((t) => [t.label, t.status, t.kind, t.background])).toEqual([
      ["Popover redesign", "running", "agent", true],
      ["Web copy", "done", "agent", true],
    ]);
    expect(tasks[1]?.summary).toBe("Released it. Done.");
    expect(tasks[0]?.agentId).toBe("01a1862e-aaaa-7000-8000-000000000001");
  });
});
