import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { claudeSteps, readActivity } from "./activity.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function transcript(entries: unknown[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "activity-"));
  dirs.push(dir);
  const file = path.join(dir, "t.jsonl");
  fs.writeFileSync(file, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  return file;
}

/** One block of an assistant message, the way Claude Code writes them: an entry per block, one id. */
function block(id: string, content: Record<string, unknown>, at = "2026-09-26T03:00:00.000Z") {
  return { type: "assistant", timestamp: at, message: { id, role: "assistant", content: [content] } };
}

/** The last block of a message that ended the turn, the way Claude Code stamps it. */
function ended(id: string, content: Record<string, unknown>, at = "2026-09-26T03:00:00.000Z") {
  const entry = block(id, content, at);
  return { ...entry, message: { ...entry.message, stop_reason: "end_turn" } };
}

const user = (content: unknown, at = "2026-09-26T02:59:00.000Z") => ({
  type: "user",
  timestamp: at,
  message: { content },
});

describe("readActivity for Claude", () => {
  it("finds the turn's steps when image-sized entries push its start out of the tail window", () => {
    const image = "A".repeat(700 * 1024);
    const file = transcript([
      user([
        { type: "image", source: { type: "base64", media_type: "image/png", data: image } },
        { type: "text", text: "refine this page" },
      ]),
      block("m1", { type: "tool_use", id: "t1", name: "Read", input: { file_path: "/w/shot.png" } }),
      user([
        {
          type: "tool_result",
          tool_use_id: "t1",
          content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: image } }],
        },
      ]),
      block("m2", { type: "thinking", thinking: "The record button is too wide." }),
      block("m2", { type: "tool_use", id: "t2", name: "Agent", input: { description: "restyle the button" } }),
    ]);
    const read = readActivity("claude", file);
    expect(read.steps.map((step) => step.text)).toEqual([
      "Read shot.png",
      "The record button is too wide.",
      "Start restyle the button",
    ]);
    // A second poll of the unchanged file answers the same.
    expect(readActivity("claude", file)).toEqual(read);
  });

  it("lists the current turn's thinking, notes and tool calls in order, each block once", () => {
    const file = transcript([
      user("an earlier question"),
      ended("m0", { type: "text", text: "An earlier answer." }),
      user("fix the flaky test"),
      block("m1", { type: "thinking", thinking: "The retry loop races the timer." }),
      block("m1", { type: "text", text: "Found it; patching the timer." }),
      block("m1", { type: "tool_use", id: "t1", name: "Edit", input: { file_path: "/w/src/timer.ts" } }),
      // Written again as it streamed: must not appear twice.
      block("m1", { type: "tool_use", id: "t1", name: "Edit", input: { file_path: "/w/src/timer.ts" } }),
      user([{ type: "tool_result", tool_use_id: "t1", content: "ok" }]),
      block("m2", {
        type: "tool_use",
        id: "t2",
        name: "Bash",
        input: { command: "npm test", description: "Run tests" },
      }),
    ]);

    expect(readActivity("claude", file)).toEqual({
      total: 4,
      steps: [
        { kind: "thinking", text: "The retry loop races the timer.", at: "2026-09-26T03:00:00.000Z" },
        { kind: "note", text: "Found it; patching the timer.", at: "2026-09-26T03:00:00.000Z" },
        { kind: "tool", text: "Edit timer.ts", at: "2026-09-26T03:00:00.000Z" },
        { kind: "tool", text: "Run tests", at: "2026-09-26T03:00:00.000Z" },
      ],
    });
  });

  it("keeps a worker reporting in as part of the turn, not the start of a new one", () => {
    const file = transcript([
      user("render all nine scenes"),
      block("m1", {
        type: "tool_use",
        id: "a1",
        name: "Agent",
        input: { description: "scene 1", run_in_background: true },
      }),
      user(
        '<task-notification>\n<task-id>x</task-id>\n<status>completed</status>\n<summary>Agent "scene 1" finished</summary>',
      ),
      block("m2", { type: "text", text: "Scene 1 is in." }),
    ]);

    expect(readActivity("claude", file).steps.map((step) => [step.kind, step.text])).toEqual([
      ["tool", "Start scene 1 in the background"],
      ["background", 'Agent "scene 1" finished'],
      ["note", "Scene 1 is in."],
    ]);
  });

  it("leaves out subagents' own steps and keeps only the newest when the turn is long", () => {
    const entries: unknown[] = [user("go")];
    for (let index = 0; index < 20; index += 1) {
      entries.push(
        block(`m${index}`, {
          type: "tool_use",
          id: `t${index}`,
          name: "Read",
          input: { file_path: `/w/f${index}.ts` },
        }),
      );
    }
    entries.push({ ...block("side", { type: "text", text: "a subagent's note" }), isSidechain: true });
    const activity = readActivity("claude", transcript(entries), 5);

    expect(activity.total).toBe(20);
    expect(activity.steps.map((step) => step.text)).toEqual([
      "Read f15.ts",
      "Read f16.ts",
      "Read f17.ts",
      "Read f18.ts",
      "Read f19.ts",
    ]);
  });

  it("keeps a message sent into a running turn as a step of that turn, not a new one", () => {
    const file = transcript([
      user("fix the flaky test"),
      block("m1", { type: "tool_use", id: "t1", name: "Read", input: { file_path: "/w/timer.ts" } }),
      user([{ type: "tool_result", tool_use_id: "t1", content: "…" }]),
      user("use the fake clock instead", "2026-09-26T03:00:30.000Z"),
      // Claude Code may write it again; it is one step.
      user("use the fake clock instead", "2026-09-26T03:00:30.000Z"),
      block("m2", { type: "text", text: "Switching to the fake clock." }),
    ]);

    expect(readActivity("claude", file).steps.map((step) => [step.kind, step.text])).toEqual([
      ["tool", "Read timer.ts"],
      ["you", "use the fake clock instead"],
      ["note", "Switching to the fake clock."],
    ]);
  });

  it("starts a new turn for a message sent after the last one ended", () => {
    const file = transcript([
      user("fix the flaky test"),
      ended("m1", { type: "text", text: "Fixed." }),
      user([{ type: "text", text: "now update the docs" }]),
      block("m2", { type: "tool_use", id: "t2", name: "Edit", input: { file_path: "/w/README.md" } }),
    ]);

    expect(readActivity("claude", file).steps.map((step) => [step.kind, step.text])).toEqual([
      ["tool", "Edit README.md"],
    ]);
  });

  it("treats a message after an interruption as a new turn", () => {
    const file = transcript([
      user("fix it"),
      block("m1", { type: "tool_use", id: "t1", name: "Read", input: { file_path: "/w/a.ts" } }),
      user([{ type: "text", text: "[Request interrupted by user for tool use]" }]),
      user("do something else"),
      block("m2", { type: "text", text: "Sure." }),
    ]);

    expect(readActivity("claude", file).steps.map((step) => [step.kind, step.text])).toEqual([["note", "Sure."]]);
  });
});

describe("readActivity for Codex", () => {
  it("lists notes, shown reasoning and commands since the user's last message", () => {
    const item = (payload: Record<string, unknown>) => ({
      timestamp: "2026-09-26T03:00:00.000Z",
      type: "response_item",
      payload,
    });
    const file = transcript([
      item({ type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>…" }] }),
      item({ type: "message", role: "user", content: [{ type: "input_text", text: "check the speaker images" }] }),
      // Encrypted reasoning with no summary shows nothing.
      item({ type: "reasoning", summary: [], encrypted_content: "gAAA" }),
      item({ type: "reasoning", summary: [{ type: "summary_text", text: "Looking for the v3 folder." }] }),
      item({ type: "function_call", name: "shell", arguments: JSON.stringify({ cmd: ["bash", "-lc", "ls v3"] }) }),
      item({ type: "message", role: "assistant", content: [{ type: "output_text", text: "All three are there." }] }),
    ]);

    expect(readActivity("codex", file).steps.map((step) => [step.kind, step.text])).toEqual([
      ["thinking", "Looking for the v3 folder."],
      ["tool", "Run ls v3"],
      ["note", "All three are there."],
    ]);
  });
});

describe("readActivity for Claude messages queued mid-turn", () => {
  const queued = (prompt: string, at: string, commandMode = "prompt") => ({
    type: "attachment",
    timestamp: at,
    attachment: { type: "queued_command", prompt, commandMode, origin: { kind: "human" } },
  });
  const tool = (id: string, at: string) =>
    block(id, { type: "tool_use", id: `t-${id}`, name: "Bash", input: { description: "Step" } }, at);
  const read = (entries: unknown[]) =>
    readActivity("claude", transcript(entries), 10).steps.map((s) => [s.kind, s.text]);

  it("shows a queued_command as a you step between steps", () => {
    expect(
      read([
        user("go", "2026-09-26T02:59:00.000Z"),
        tool("m1", "2026-09-26T03:00:00.000Z"),
        queued("also do X", "2026-09-26T03:00:05.000Z"),
        tool("m2", "2026-09-26T03:00:10.000Z"),
      ]),
    ).toEqual([
      ["tool", "Step"],
      ["you", "also do X"],
      ["tool", "Step"],
    ]);
  });

  it("does not repeat a steer when a user copy follows", () => {
    expect(
      read([
        user("go"),
        tool("m1", "2026-09-26T03:00:00.000Z"),
        queued("also do X", "2026-09-26T03:00:05.000Z"),
        user("also do X", "2026-09-26T03:00:06.000Z"),
      ]).filter(([kind]) => kind === "you"),
    ).toEqual([["you", "also do X"]]);
  });

  const queuedFull = (attachment: Record<string, unknown>, uuid: string, at: string) => ({
    type: "attachment",
    uuid,
    timestamp: at,
    attachment: { type: "queued_command", prompt: "x", ...attachment },
  });
  const youOf = (entries: unknown[]) => read(entries).filter(([kind]) => kind === "you");
  const base = [user("go"), tool("m1", "2026-09-26T03:00:00.000Z")];

  it("keeps two identical messages as two steps, each at its own place", () => {
    expect(
      read([
        ...base,
        queuedFull({ prompt: "again", commandMode: "prompt" }, "u1", "2026-09-26T03:00:05.000Z"),
        tool("m2", "2026-09-26T03:00:20.000Z"),
        queuedFull({ prompt: "again", commandMode: "prompt" }, "u2", "2026-09-26T03:00:40.000Z"),
      ]),
    ).toEqual([
      ["tool", "Step"],
      ["you", "again"],
      ["tool", "Step"],
      ["you", "again"],
    ]);
  });

  it("shows one message written as a queued_command and again as a user entry only once", () => {
    // Equal text within 2 s.
    expect(
      youOf([
        ...base,
        queuedFull({ prompt: "same", commandMode: "prompt" }, "u1", "2026-09-26T03:00:05.000Z"),
        user("same", "2026-09-26T03:00:06.500Z"),
      ]),
    ).toEqual([["you", "same"]]);
    // The user entry's uuid is the attachment's source_uuid, whatever the clock says.
    expect(
      youOf([
        ...base,
        queuedFull({ prompt: "same", commandMode: "prompt", source_uuid: "src-1" }, "u1", "2026-09-26T03:00:05.000Z"),
        { ...user("same", "2026-09-26T03:05:00.000Z"), uuid: "src-1" },
      ]),
    ).toEqual([["you", "same"]]);
    // The same text a minute later is a new message.
    expect(
      youOf([
        ...base,
        queuedFull({ prompt: "same", commandMode: "prompt" }, "u1", "2026-09-26T03:00:05.000Z"),
        user("same", "2026-09-26T03:01:06.000Z"),
      ]),
    ).toEqual([
      ["you", "same"],
      ["you", "same"],
    ]);
  });

  it("never shows the coordinator's instructions to a subagent as you", () => {
    const side = (entry: Record<string, unknown>) => ({ ...entry, isSidechain: true });
    const steps = claudeSteps(
      [
        side(user("Investigate the build")),
        side(tool("s1", "2026-09-26T03:00:00.000Z")),
        side(queuedFull({ prompt: "Also check the logs", commandMode: "prompt" }, "q1", "2026-09-26T03:00:05.000Z")),
        side(user("Also check the tests", "2026-09-26T03:00:09.000Z")),
        side(tool("s2", "2026-09-26T03:00:10.000Z")),
      ],
      280,
      { sidechain: true },
    );
    expect(steps.map((step) => step.kind)).toEqual(["tool", "tool"]);
  });
});
