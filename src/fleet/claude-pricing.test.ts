import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { ClaudeCostReader } from "./claude-cost.js";

import { estimateMessageCostUsd } from "./claude-pricing.js";

describe("estimateMessageCostUsd", () => {
  it("prices plain input and output tokens", () => {
    // Opus 5: $5/$25 per MTok.
    const cost = estimateMessageCostUsd("claude-opus-5", { input_tokens: 1_000_000, output_tokens: 1_000_000 });
    expect(cost).toBeCloseTo(30, 5);
  });

  it("discounts a cache read to 0.1x the input rate", () => {
    const cost = estimateMessageCostUsd("claude-opus-5", { cache_read_input_tokens: 1_000_000 });
    expect(cost).toBeCloseTo(0.5, 5);
  });

  it("uses the TTL breakdown when present, at 2x for the 1-hour tier", () => {
    const cost = estimateMessageCostUsd("claude-opus-5", {
      cache_creation: { ephemeral_1h_input_tokens: 1_000_000, ephemeral_5m_input_tokens: 0 },
    });
    expect(cost).toBeCloseTo(10, 5);
  });

  it("returns null rather than a fabricated number for an unpriced model", () => {
    expect(estimateMessageCostUsd("some-future-model", { input_tokens: 1000 })).toBeNull();
  });

  it("matches the real ratio between models: Opus costs 5x Haiku for the same input", () => {
    const opus = estimateMessageCostUsd("claude-opus-5", { input_tokens: 1_000_000 })!;
    const haiku = estimateMessageCostUsd("claude-haiku-4-5", { input_tokens: 1_000_000 })!;
    expect(opus / haiku).toBeCloseTo(5, 5);
  });
});

const temporaryFiles: string[] = [];

function makeTranscript(entries: unknown[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-cost-"));
  const file = path.join(dir, "session.jsonl");
  fs.writeFileSync(file, entries.map((entry) => JSON.stringify(entry)).join("\n"));
  temporaryFiles.push(file);
  return file;
}

function assistantEntry(id: string, model: string, usage: Record<string, unknown>): unknown {
  return { type: "assistant", isSidechain: false, message: { id, model, usage } };
}

afterEach(() => {
  while (temporaryFiles.length > 0) {
    fs.rmSync(path.dirname(temporaryFiles.pop() as string), { recursive: true, force: true });
  }
});

describe("ClaudeCostReader", () => {
  it("counts a repeated message id once, keeping the last occurrence", () => {
    // Claude Code writes the same assistant message more than once as it is
    // finalised during streaming. Summing every occurrence doubled a real
    // session's cost against Anthropic's own authoritative figure.
    const file = makeTranscript([
      assistantEntry("msg_1", "claude-opus-5", { input_tokens: 100, output_tokens: 50 }),
      assistantEntry("msg_1", "claude-opus-5", { input_tokens: 100, output_tokens: 50 }),
      assistantEntry("msg_1", "claude-opus-5", { input_tokens: 100, output_tokens: 50 }),
    ]);

    const cost = new ClaudeCostReader().read(file, null);

    expect(cost).toBeCloseTo((100 * 5 + 50 * 25) / 1_000_000, 6);
  });

  it("returns null rather than reporting zero when every message is unpriced", () => {
    const file = makeTranscript([assistantEntry("msg_1", "some-future-model", { input_tokens: 1000 })]);

    // A silent 0 would read as "this session was free", which is worse than
    // admitting the estimate could not be made.
    expect(new ClaudeCostReader().read(file, null)).toBeNull();
  });
});
