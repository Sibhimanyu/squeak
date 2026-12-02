import { describe, expect, it } from "vitest";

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
