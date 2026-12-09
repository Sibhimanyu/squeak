import { describe, expect, it } from "vitest";
import { speakReply, type AnswerFollower } from "./answer-audio.js";
import type { Clip } from "./clips.js";
import type { PhoneCall } from "./phone.js";

const clipOf = (text: string): Clip => ({ text, mulaw: Buffer.alloc(40, 0xff).toString("base64") });
const PARTS = ["First thing to say.", "Second thing to say.", "Third thing to say."];
const reply = (extra = {}) =>
  ({
    v: 1 as const,
    id: "ans1",
    at: 0,
    status: "answer" as const,
    text: PARTS.join(" "),
    audio: clipOf(PARTS[0]!),
    audioFollows: { parts: PARTS },
    ...extra,
  }) satisfies Parameters<typeof speakReply>[1];

function fakeCall(said: string[]): PhoneCall {
  return { open: true, say: async (text: string) => void said.push(text) } as unknown as PhoneCall;
}
function follower(have: Record<number, Clip>, stops: string[]): AnswerFollower {
  return {
    wait: async (index) => have[index] ?? null,
    stop: () => void stops.push("stop"),
  };
}

describe("speakReply", () => {
  it("plays the first clip at once, then each sentence in order, as seeded Mac clips", async () => {
    const said: string[] = [];
    const seeded: string[] = [];
    const stops: string[] = [];
    await speakReply(fakeCall(said), reply(), {
      uplink: { followAnswer: () => follower({ 1: clipOf(PARTS[1]!), 2: clipOf(PARTS[2]!) }, stops) },
      seed: (clips) => seeded.push(...clips.map((c) => c.text)),
    });
    expect(said).toEqual(PARTS);
    expect(seeded).toEqual(PARTS);
    expect(stops).toEqual(["stop"]);
  });

  it("speaks each late sentence itself, one part at a time, never the whole remainder", async () => {
    const said: string[] = [];
    const trace: string[] = [];
    await speakReply(fakeCall(said), reply(), {
      uplink: { followAnswer: () => follower({}, []) },
      seed: () => undefined,
      trace: (line) => trace.push(line),
    });
    expect(said).toEqual(PARTS);
    expect(trace).toContain("step: Sentence 2 spoken by the add-on");
    expect(trace).toContain("step: Sentence 3 spoken by the add-on");
  });

  it("speaks the whole text for a reply without audioFollows, or an uplink that cannot follow", async () => {
    const said: string[] = [];
    await speakReply(fakeCall(said), reply({ audioFollows: undefined }), {
      uplink: { followAnswer: () => null as never },
    });
    await speakReply(fakeCall(said), reply(), { uplink: {} });
    expect(said).toEqual([PARTS.join(" "), PARTS.join(" ")]);
  });
});
