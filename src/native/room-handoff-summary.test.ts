import { afterEach, describe, expect, it } from "vitest";

import { writeSummaryLine, type SummaryAsk, type SummaryWriterPort } from "./room-handoff-summary.js";

const before = process.env.SQUEAK_ROOM_CARDS;
afterEach(() => {
  if (before === undefined) delete process.env.SQUEAK_ROOM_CARDS;
  else process.env.SQUEAK_ROOM_CARDS = before;
});

const GOOD = { headline: "Wren, please check the camera page", status: "Needs you", points: ["It looks too dark"] };
const PROSE = "Pip asks Wren to check the camera page.";
const MESSAGE = "Wren, please look at the camera page again; the preview is too dark on the new build.";

function model(cards: string[]) {
  const asks: (SummaryAsk | undefined)[] = [];
  const writer: SummaryWriterPort = {
    write: async (_m, _s, ask) => {
      asks.push(ask);
      return ask?.card ? (cards[asks.filter((a) => a?.card).length - 1] ?? "") : PROSE;
    },
  };
  return { asks, writer };
}

describe("hand-off summary as a card (17.3)", () => {
  it("valid card JSON: the headline is the summary and the message is the details", async () => {
    process.env.SQUEAK_ROOM_CARDS = "on";
    const m = model([JSON.stringify(GOOD)]);
    const line = await writeSummaryLine([m.writer], MESSAGE, 1000);
    expect(line?.summary).toBe(GOOD.headline);
    expect(line?.card).toMatchObject({ ...GOOD, details: MESSAGE });
  });

  it("invalid then valid: exactly two model calls, the second carrying the reason", async () => {
    process.env.SQUEAK_ROOM_CARDS = "on";
    const m = model(["{", JSON.stringify(GOOD)]);
    const line = await writeSummaryLine([m.writer], MESSAGE, 1000);
    expect(line?.card).toBeDefined();
    expect(m.asks).toHaveLength(2);
    expect(m.asks[1]!.retry!.reason).toMatch(/JSON/);
  });
});
