import { describe, expect, it } from "vitest";
import type { SessionMessageRecord } from "../../src/types.js";
import { buildTranscript, readTranscript, type TranscriptRowSource } from "./transcript.js";
import { readWorkBetween } from "./work-steps.js";

function assistant(id: string, turnId: string, blocks: unknown[], type = "assistant"): SessionMessageRecord {
  return {
    id,
    role: "assistant",
    content: JSON.stringify({ type, message: { role: "assistant", content: blocks } }),
    sentAt: "2026-09-22 04:11:37",
    turnId,
    model: null,
  };
}

// Newest first, as the registry returns them.
const rows: SessionMessageRecord[] = [
  {
    id: "r",
    role: "assistant",
    content: JSON.stringify({ type: "result", result: "done" }),
    sentAt: null,
    turnId: "t2",
    model: null,
  },
  assistant("a3", "t2", [{ type: "text", text: "Final answer" }]),
  assistant("a2", "t2", [{ type: "tool_use", name: "Bash", input: { command: "secret" } }]),
  assistant("a1", "t2", [
    { type: "thinking", thinking: "hmm" },
    { type: "text", text: "Looking" },
  ]),
  { id: "u2", role: "user", content: "go", sentAt: "2026-09-22T04:11:00Z", turnId: "t2", model: null },
  {
    id: "tr",
    role: "user",
    content: JSON.stringify({
      type: "user",
      message: { role: "user", content: [{ type: "tool_result", content: "out" }] },
    }),
    sentAt: null,
    turnId: "t1",
    model: null,
  },
  {
    id: "sys",
    role: "assistant",
    content: JSON.stringify({ type: "system", subtype: "init" }),
    sentAt: null,
    turnId: "t1",
    model: null,
  },
  { id: "u1", role: "user", content: "hello", sentAt: null, turnId: "t1", model: null },
];

describe("buildTranscript", () => {
  it("returns the newest messages when the limit bites, and says it is incomplete", () => {
    const result = buildTranscript(rows, { limit: 2, scanRows: 600 });
    expect(result.messages.map((m) => m.id)).toEqual(["a1", "a3"]);
    expect(result.complete).toBe(false);
  });
});

describe("readTranscript (paging by rowid)", () => {
  const toolRow = (n: number): SessionMessageRecord => ({
    role: "assistant",
    content: JSON.stringify({
      type: "assistant",
      message: { role: "assistant", content: [{ type: "tool_use", name: "Bash", input: {} }] },
    }),
    sentAt: null,
    turnId: "t",
    model: null,
    id: `tool-${n}`,
  });
  const text = (role: "user" | "assistant", body: string): SessionMessageRecord =>
    role === "user"
      ? { role, content: body, sentAt: null, turnId: "t", model: null }
      : assistant("x", "t", [{ type: "text", text: body }]);

  /** Oldest first; rowids are 1-based positions. */
  function source(all: SessionMessageRecord[]): TranscriptRowSource & { reads: number[] } {
    const reads: number[] = [];
    return {
      reads,
      listSessionMessagesPage(_session, before, limit) {
        reads.push(limit);
        const upto = before === null ? all.length : before - 1;
        const out: SessionMessageRecord[] = [];
        for (let rowid = upto; rowid >= 1 && out.length < limit; rowid -= 1) {
          out.push({ ...all[rowid - 1]!, cursor: String(rowid) });
        }
        return out;
      },
    };
  }

  const longTurn = () => [
    text("user", "first prompt"),
    text("assistant", "first answer"),
    text("user", "the long task"),
    ...Array.from({ length: 700 }, (_, n) => toolRow(n)),
    text("assistant", "done at last"),
  ];

  it("reaches the prompt of a 700-row turn that a fixed 600-row window hides", () => {
    const result = readTranscript(source(longTurn()), "s", { limit: 3 });
    expect(result.messages.map((message) => message.text)).toEqual(["first answer", "the long task", "done at last"]);
    expect(result.messages[1]!.workBefore).toBeUndefined();
    expect(result.messages[2]!.workBefore).toBe(700);
    expect(result.nextBefore).toBe("2");
    expect(result.complete).toBe(false);
  });

  it("pages back with the cursor without repeating or skipping a message, then says complete", () => {
    const src = source(longTurn());
    const first = readTranscript(src, "s", { limit: 2 });
    expect(first.messages.map((m) => m.text)).toEqual(["the long task", "done at last"]);
    const second = readTranscript(src, "s", { limit: 2, before: Number(first.nextBefore) });
    expect(second.messages.map((m) => m.text)).toEqual(["first prompt", "first answer"]);
    expect(second.complete).toBe(true);
    expect(second.nextBefore).toBeNull();
  });
});

describe("labelled steps between messages", () => {
  const envelope = (blocks: unknown[]) => JSON.stringify({ type: "assistant", message: { content: blocks } });
  const row = (n: number, role: "user" | "assistant", content: string): SessionMessageRecord => ({
    id: `m${n}`,
    cursor: String(n),
    role,
    content,
    sentAt: null,
    turnId: "t",
    model: null,
  });
  const text = (n: number, t: string) => row(n, "assistant", envelope([{ type: "text", text: t }]));
  const tools = (n: number, ...blocks: unknown[]) => row(n, "assistant", envelope(blocks));
  const source = (rows: SessionMessageRecord[]) => ({
    listSessionMessagesPage: (_s: string, before: number | null, limit: number) =>
      rows
        .filter((r) => before === null || Number(r.cursor) < before)
        .sort((a, b) => Number(b.cursor) - Number(a.cursor))
        .slice(0, limit),
  });

  describe("readWorkBetween", () => {
    const rows = [
      row(1, "user", "go"),
      text(2, "On it"),
      tools(
        3,
        { type: "thinking", thinking: "plan it" },
        { type: "tool_use", name: "Read", input: { file_path: "/a/b.ts", secret: "x" } },
      ),
      tools(4, { type: "tool_use", name: "Bash", input: { command: "rm -rf secret", description: "Clean up" } }),
      text(5, "Done"),
      tools(6, { type: "tool_use", name: "Edit", input: { file_path: "/z.ts" } }),
    ];

    it("lists the labelled tool calls between the previous message and this one, oldest first", () => {
      const work = readWorkBetween(source(rows), "s", "5");
      expect(work).toEqual({
        steps: [
          { kind: "thinking", text: "plan it" },
          { kind: "tool", text: "Read b.ts" },
          { kind: "tool", text: "Clean up" },
        ],
        more: 0,
      });
    });
  });
});
