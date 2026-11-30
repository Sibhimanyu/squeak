import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { lastAgentMessage } from "./last-agent-message.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function writeTranscript(entries: unknown[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "last-agent-message-"));
  dirs.push(dir);
  const file = path.join(dir, "transcript.jsonl");
  fs.writeFileSync(file, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  return file;
}

function claudeTurn(question: string, answer: string, at: string): unknown[] {
  return [
    { type: "user", timestamp: at, message: { role: "user", content: question } },
    {
      type: "assistant",
      timestamp: at,
      message: { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: answer }] },
    },
  ];
}

describe("lastAgentMessage", () => {
  it("returns Claude's last text once the turn has ended, skipping tool results", () => {
    const transcript = writeTranscript([
      ...claudeTurn("first", "old answer", "2026-09-25T13:00:00.000Z"),
      { type: "user", timestamp: "2026-09-25T13:10:00.000Z", message: { content: "second" } },
      {
        type: "assistant",
        timestamp: "2026-09-25T13:10:01.000Z",
        message: { stop_reason: "tool_use", content: [{ type: "text", text: "Looking." }, { type: "tool_use" }] },
      },
      {
        type: "user",
        timestamp: "2026-09-25T13:10:02.000Z",
        message: { content: [{ type: "tool_result", content: "files" }] },
      },
      {
        type: "assistant",
        timestamp: "2026-09-25T13:10:03.000Z",
        message: { stop_reason: "end_turn", content: [{ type: "text", text: "A) this\nB) that" }] },
      },
    ]);

    expect(lastAgentMessage("claude", transcript)).toBe("A) this\nB) that");
  });

  it("is null while a Claude turn is still running, so an old question is not resurfaced", () => {
    const transcript = writeTranscript([
      ...claudeTurn("first", "A) old question", "2026-09-25T13:00:00.000Z"),
      { type: "user", timestamp: "2026-09-25T13:10:00.000Z", message: { content: "B" } },
    ]);

    expect(lastAgentMessage("claude", transcript)).toBeNull();
  });
});

describe("lastAgentMessage for Codex", () => {
  it("returns the task's last agent message once it completed, null while it runs", () => {
    const started = { type: "event_msg", timestamp: "2026-09-25T13:00:00.000Z", payload: { type: "task_started" } };
    const done = {
      type: "event_msg",
      timestamp: "2026-09-25T13:00:05.000Z",
      payload: { type: "task_complete", last_agent_message: "All set." },
    };
    expect(lastAgentMessage("codex", writeTranscript([started, done]))).toBe("All set.");
    expect(lastAgentMessage("codex", writeTranscript([started]))).toBeNull();
  });
});
