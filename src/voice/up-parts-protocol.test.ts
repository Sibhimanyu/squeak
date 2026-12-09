import { describe, expect, it } from "vitest";

import { generateChannel } from "../remote/remote-crypto.js";
import {
  MAX_UP_PARTS,
  readUp,
  readUpPart,
  sealUp,
  sealUpPart,
  upAudioId,
  upPartHash,
  type UpMessage,
} from "./memo-protocol.js";
import { sealBody } from "./relay-protocol.js";

const { key } = generateChannel();
const now = 1_800_000_000_000;
const hash = (text: string): string => upPartHash(Buffer.from(text));

function up(extra: Record<string, unknown>, id = "m1") {
  const body = { v: 1, id, at: now, expiresAt: now + 60_000, ...extra };
  return readUp(key, id, sealUp(key, body as UpMessage), now);
}

describe("an up message carries its audio whole or in pieces", () => {
  const memo = { kind: "memo", dirVersion: "v1", choice: 1 };

  it("refuses both fields, neither, a bad hash, an empty or too long list", () => {
    expect(up({ ...memo, audio: "b3B1cw==", audioParts: [hash("a")] })).toMatchObject({ ok: false });
    expect(up({ ...memo })).toMatchObject({ ok: false });
    expect(up({ ...memo, audioParts: ["nothex"] })).toMatchObject({ ok: false });
    expect(up({ ...memo, audioParts: [hash("a").toUpperCase()] })).toMatchObject({ ok: false });
    expect(up({ ...memo, audioParts: [] })).toMatchObject({ ok: false });
    expect(up({ ...memo, audioParts: "x" })).toMatchObject({ ok: false });
    const many = Array.from({ length: MAX_UP_PARTS + 1 }, (_, i) => hash(String(i)));
    expect(up({ ...memo, audioParts: many })).toMatchObject({ ok: false });
    expect(up({ ...memo, audioParts: many.slice(0, MAX_UP_PARTS) })).toMatchObject({ ok: true });
  });
});

describe("a piece of a recording", () => {
  const opus = Buffer.from("opus bytes");

  it("opens only under its own id, and carries its stream and number", () => {
    const id = upAudioId("stream-1", 3);
    expect(id).toBe("upaudio-stream-1-3");
    const doc = sealUpPart(key, "stream-1", 3, opus, now);
    expect(readUpPart(key, id, doc)).toEqual({ stream: "stream-1", index: 3, opus });
    // Moved to another id, or another number: it does not open.
    expect(readUpPart(key, upAudioId("stream-1", 4), doc)).toBeNull();
    expect(readUpPart(key, "upaudio-other-3", doc)).toBeNull();
    expect(readUpPart(key, "audio-stream-1-3", doc)).toBeNull();
  });

  it("is refused under another key, with a wrong number or without bytes", () => {
    const id = upAudioId("s", 0);
    expect(readUpPart(generateChannel().key, id, sealUpPart(key, "s", 0, opus, now))).toBeNull();
    expect(readUpPart(key, upAudioId("s", MAX_UP_PARTS), sealUpPart(key, "s", MAX_UP_PARTS, opus, now))).toBeNull();
    const empty = sealBody(key, "up", id, { v: 1, stream: "s", n: 0, opus: "" }, now);
    expect(readUpPart(key, id, empty)).toBeNull();
  });
});
