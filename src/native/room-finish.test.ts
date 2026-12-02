import { afterEach, describe, expect, it } from "vitest";

import { writeFinishLine, type FinishInput, type FinishWriterPort } from "./room-finish.js";
import { renderCard } from "./room-voice.js";

const before = process.env.SQUEAK_ROOM_CARDS;
afterEach(() => {
  if (before === undefined) delete process.env.SQUEAK_ROOM_CARDS;
  else process.env.SQUEAK_ROOM_CARDS = before;
});

const GOOD = {
  headline: "The login page is fixed",
  status: "Done",
  points: ["The button works again", "Nothing else changed"],
  forYou: "Try signing in.",
};
const PROSE = "I fixed the login page. Everything still works.";
const input: FinishInput = { task: "fix login", reply: "Fixed." };

/** A model that answers each card ask from `cards` in turn, and a prose ask with prose; records every ask. */
function model(cards: string[]) {
  const asks: FinishInput[] = [];
  const writer: FinishWriterPort = {
    write: async (i) => {
      asks.push(i);
      return i.card ? (cards[asks.filter((a) => a.card).length - 1] ?? "") : PROSE;
    },
  };
  return { asks, writer };
}

describe("model-written finish line as a card (17.3)", () => {
  it("valid card JSON gives a card whose text is the plain rendering", async () => {
    process.env.SQUEAK_ROOM_CARDS = "on";
    const m = model([JSON.stringify(GOOD)]);
    const line = await writeFinishLine([m.writer], input, 1000);
    expect(line?.card).toMatchObject(GOOD);
    expect(line?.text).toBe(renderCard(line!.card!));
    expect(m.asks).toHaveLength(1);
  });

  it("accepts the JSON inside a code fence", async () => {
    process.env.SQUEAK_ROOM_CARDS = "on";
    const m = model(["```json\n" + JSON.stringify(GOOD) + "\n```"]);
    expect((await writeFinishLine([m.writer], input, 1000))?.card?.headline).toBe(GOOD.headline);
  });

  it("invalid JSON then valid JSON on the retry gives the card, in exactly two model calls, the second with the reason", async () => {
    process.env.SQUEAK_ROOM_CARDS = "on";
    const m = model(["not json at all", JSON.stringify(GOOD)]);
    const line = await writeFinishLine([m.writer], input, 1000);
    expect(line?.card).toMatchObject(GOOD);
    expect(m.asks).toHaveLength(2);
    expect(m.asks[1]!.retry).toMatchObject({ previous: "not json at all" });
    expect(m.asks[1]!.retry!.reason).toMatch(/JSON/);
  });

  it("a card RoomVoice refuses is regenerated once with the voice reason", async () => {
    process.env.SQUEAK_ROOM_CARDS = "on";
    const bad = JSON.stringify({ ...GOOD, headline: "Fixed src/native/room-finish.ts" });
    const m = model([bad, JSON.stringify(GOOD)]);
    expect((await writeFinishLine([m.writer], input, 1000))?.card).toBeDefined();
    expect(m.asks[1]!.retry!.reason).toMatch(/headline/);
  });

  it("invalid twice falls back to the prose line", async () => {
    process.env.SQUEAK_ROOM_CARDS = "on";
    const m = model(["nope", "still nope"]);
    const line = await writeFinishLine([m.writer], input, 1000);
    expect(line).toEqual({ text: PROSE });
    expect(m.asks.map((a) => !!a.card)).toEqual([true, true, false]);
  });

  it("flag off asks for prose exactly as before", async () => {
    process.env.SQUEAK_ROOM_CARDS = "off";
    const m = model([JSON.stringify(GOOD)]);
    expect(await writeFinishLine([m.writer], input, 1000)).toEqual({ text: PROSE });
    expect(m.asks).toHaveLength(1);
    expect(m.asks[0]).toEqual(input);
  });
});
