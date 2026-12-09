import { describe, expect, it } from "vitest";

import { busyAt, CALL_BUSY_MS } from "./call-in-hold.js";
import { confirmStep } from "./call-in-confirm.js";
import { MemoIntake } from "./call-in-intake.js";
import type { IntakeDependencies } from "./call-in-types.js";
import { PARTS_SAYS } from "./prompts.js";

const intake = (extra: Partial<IntakeDependencies> = {}) => {
  const deps = {
    store: { get: async () => null, delete: async () => undefined, list: async () => [] },
    channel: "c",
    key: "k",
    transcriber: { transcribe: async (audio: Buffer) => `heard ${audio.length}` },
    partsWaitMs: 20,
    partsPollMs: 5,
    ...extra,
  } as unknown as IntakeDependencies;
  return new MemoIntake(deps, { now: () => 0 });
};

describe("MemoIntake", () => {
  it("takes a whole recording as it is and notes its size", async () => {
    const speech = await intake().audioOf({ id: "m", audio: Buffer.alloc(2048).toString("base64") });
    expect(speech).toMatchObject({ kind: "opus", note: "2 KB" });
  });

  it("refuses pieces when the transcriber cannot decode them", async () => {
    const speech = await intake().audioOf({ id: "m", audioParts: ["h"] });
    expect(speech).toEqual({ kind: "refused", reason: PARTS_SAYS.unsupported });
  });

  it("refuses, never takes a partial recording, when a piece does not arrive in time", async () => {
    const decoding = {
      transcribe: async () => "",
      decode: async () => Buffer.alloc(1),
      transcribePcm: async () => "",
    };
    const speech = await intake({ transcriber: decoding }).audioOf({ id: "m", audioParts: ["h"] });
    expect(speech).toEqual({ kind: "refused", reason: PARTS_SAYS.missing });
  });

  it("sends a plain recording to the transcriber", async () => {
    const text = await intake().transcribeUp({ kind: "opus", audio: Buffer.alloc(3), note: "" });
    expect(text).toBe("heard 3");
  });
});

describe("confirm and hold", () => {
  it("reads a yes, a no, and asks again once before declining", () => {
    expect(confirmStep("yeah go ahead", 0)).toEqual({ step: "yes" });
    expect(confirmStep("cancel that", 1)).toEqual({ step: "declined" });
    expect(confirmStep("hmm", 0)).toEqual({ step: "again", tries: 1 });
    expect(confirmStep("hmm", 1)).toEqual({ step: "declined" });
  });

  it("is busy for three minutes after the last message, not after", () => {
    const a = { since: 0, last: 10_000 };
    expect(busyAt(null, 0)).toEqual({ busy: false });
    expect(busyAt(a, 10_000 + CALL_BUSY_MS)).toEqual({ busy: true, since: 0 });
    expect(busyAt(a, 10_001 + CALL_BUSY_MS)).toEqual({ busy: false });
  });
});
