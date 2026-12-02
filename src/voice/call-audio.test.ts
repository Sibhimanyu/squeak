import { describe, expect, it, vi } from "vitest";

import type { Clip } from "./clips.js";
import { callPrompts, PromptClipCache, renderCallClips } from "./natural-voice.js";

const script = {
  greeting: "Squeak. Blume needs an answer.",
  question: "Which way? Press 1 for A.",
  options: [{ letter: "A", title: "Merge" }],
};

const fakeClip = (text: string, bytes = 30): Clip => ({
  text,
  mulaw: Buffer.alloc(bytes, 0xff).toString("base64"),
});

describe("renderCallClips output list", () => {
  it("returns one clip per call prompt, in the order callPrompts gives, and tells each as it is made", async () => {
    const seen: string[] = [];
    const told: string[] = [];
    const got = await renderCallClips(
      {
        usable: true,
        clip: async (text) => {
          seen.push(text);
          return fakeClip(text);
        },
      },
      script,
      "both",
      25_000,
      Date.now,
      (clip) => told.push(clip.text),
    );
    const expected = callPrompts(script, "both");
    expect(seen).toEqual(expected);
    expect(got?.map((c) => c.text)).toEqual(expected);
    expect(told).toEqual(expected);
  });
});

describe("PromptClipCache", () => {
  it("renders a prompt once per voice, reports progress, and forgets what a rebuild no longer asks for", async () => {
    const clip = vi.fn(async (text: string) => fakeClip(text));
    let voice = "heart";
    const cache = new PromptClipCache({ usable: true, clip }, () => voice);
    const progress: Array<[number, number]> = [];
    expect((await cache.clips(["a", "b"], (done, total) => progress.push([done, total]))).map((c) => c.text)).toEqual([
      "a",
      "b",
    ]);
    expect(progress).toEqual([
      [1, 2],
      [2, 2],
    ]);
    await cache.clips(["a", "b"]);
    expect(clip).toHaveBeenCalledTimes(2);
    await cache.clips(["a"]);
    await cache.clips(["a", "b"]);
    expect(clip).toHaveBeenCalledTimes(3);
    voice = "nova";
    await cache.clips(["a"]);
    expect(clip).toHaveBeenCalledTimes(4);
  });

  it("stops rendering anew past its seconds budget, and gives nothing when the voice is off", async () => {
    const clip = vi.fn(async (text: string) => fakeClip(text, 8000));
    const cache = new PromptClipCache({ usable: true, clip }, () => "heart", 1);
    expect((await cache.clips(["a", "b", "c"])).map((c) => c.text)).toEqual(["a"]);
    const off = new PromptClipCache({ usable: false, clip }, () => "heart");
    expect(await off.clips(["a"])).toEqual([]);
  });
});
