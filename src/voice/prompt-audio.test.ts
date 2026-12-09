import { describe, expect, it } from "vitest";

import { FakeRtdb } from "../remote/fake-rtdb.js";
import { generateChannel } from "../remote/remote-crypto.js";
import { RtdbRest } from "../remote/rtdb-rest.js";
import { readClip, type Clip } from "./clips.js";
import { DirectoryCache } from "./directory-cache.js";
import { PromptClipCache } from "./natural-voice.js";
import {
  audioDocId,
  audioPath,
  dirPath,
  readAudio,
  readDown,
  sealAudio,
  sealDirectory,
  sealDown,
} from "./memo-protocol.js";

const clipOf = (text: string, bytes: number): Clip => ({ text, mulaw: Buffer.alloc(bytes, 0xff).toString("base64") });

describe("audio documents", () => {
  it("seals and opens a document, and rejects a wrong id or bad clips", () => {
    const { key } = generateChannel();
    const doc = sealAudio(key, "audio-v1-0", "v1", [clipOf("hello", 100)], 1);
    expect(readAudio(key, "audio-v1-0", doc)?.clips[0]?.text).toBe("hello");
    expect(readAudio(key, "audio-v1-1", doc)).toBeNull();
    expect(readAudio(key, "bad id!", doc)).toBeNull();
    const bad = sealAudio(key, "audio-v1-0", "v1", [{ text: "x", mulaw: "***" }], 1);
    expect(readAudio(key, "audio-v1-0", bad)).toBeNull();
  });
});

describe("transcript audio", () => {
  it("keeps a valid clip and drops a malformed one without losing the transcript", () => {
    const { key } = generateChannel();
    const good = sealDown(key, {
      v: 1,
      id: "m",
      at: 1,
      status: "transcript",
      text: "hi",
      label: "a",
      audio: clipOf("s", 50),
    });
    const read = readDown(key, "m", good);
    expect(read?.status === "transcript" && read.audio?.text).toBe("s");
    const bad = sealDown(key, {
      v: 1,
      id: "m",
      at: 1,
      status: "transcript",
      text: "hi",
      label: "a",
      audio: { text: "s", mulaw: "!!" },
    } as never);
    const lost = readDown(key, "m", bad);
    expect(lost?.status).toBe("transcript");
    expect(lost?.status === "transcript" && lost.audio).toBeUndefined();
    expect(readClip({ text: "", mulaw: "AA==" })).toBeUndefined();
  });
});

describe("DirectoryCache audio", () => {
  it("fetches the audio documents, seeds them, and keeps the old clips when a fetch fails", async () => {
    const db = new FakeRtdb();
    const store = new RtdbRest(await db.start());
    const { channelId, key } = generateChannel();
    const at = Date.now();
    const seeded: string[][] = [];
    const cache = new DirectoryCache(
      store,
      channelId,
      key,
      () => at,
      (clips) => seeded.push(clips.map((c) => c.text)),
    );
    const ids = [audioDocId("v1", 0), audioDocId("v1", 1)];
    await store.set(audioPath(channelId, ids[0]!), sealAudio(key, ids[0]!, "v1", [clipOf("a", 80)], at));
    await store.set(audioPath(channelId, ids[1]!), sealAudio(key, ids[1]!, "v1", [clipOf("b", 80)], at));
    await store.set(
      dirPath(channelId),
      sealDirectory(key, { v: 1, at, version: "v1", caller: null, items: [], audio: ids }),
    );
    await cache.refresh();
    expect(cache.clips().map((c) => c.text)).toEqual(["a", "b"]);
    expect(seeded).toEqual([["a", "b"]]);
    await cache.refresh();
    expect(seeded).toHaveLength(1);

    // A newer list whose audio is missing keeps the clips already held.
    await store.set(
      dirPath(channelId),
      sealDirectory(key, { v: 1, at, version: "v2", caller: null, items: [], audio: [audioDocId("v2", 0)] }),
    );
    await cache.refresh();
    expect(cache.clips().map((c) => c.text)).toEqual(["a", "b"]);
    await db.stop();
  });
});

describe("PromptClipCache", () => {
  it("renders only what is missing and caps new speech per rebuild", async () => {
    const calls: string[] = [];
    const natural = {
      usable: true,
      clip: async (text: string): Promise<Clip | null> => {
        calls.push(text);
        return clipOf(text, 8000 * 40);
      },
    };
    const cache = new PromptClipCache(natural, () => "af_heart", 60);
    const first = await cache.clips(["a", "b", "c"]);
    // 40 s each: the cap stops new renders after the second.
    expect(first.map((c) => c.text)).toEqual(["a", "b"]);
    const second = await cache.clips(["a", "b", "c"]);
    expect(second.map((c) => c.text)).toEqual(["a", "b", "c"]);
    expect(calls).toEqual(["a", "b", "c"]);
  });
});
