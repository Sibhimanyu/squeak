import { afterEach, describe, expect, it } from "vitest";

import { writeSummaryLine, type SummaryAsk, type SummaryWriterPort } from "./room-handoff-summary.js";
import { Room } from "./room.js";
import { NativeStore } from "./store.js";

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

  it("invalid twice falls back to the prose summary", async () => {
    process.env.SQUEAK_ROOM_CARDS = "on";
    const m = model(["x", "y"]);
    expect(await writeSummaryLine([m.writer], MESSAGE, 1000)).toEqual({ summary: PROSE });
  });

  it("flag off calls the model for prose once", async () => {
    process.env.SQUEAK_ROOM_CARDS = "off";
    const m = model([JSON.stringify(GOOD)]);
    expect(await writeSummaryLine([m.writer], MESSAGE, 1000)).toEqual({ summary: PROSE });
    expect(m.asks).toEqual([undefined]);
  });

  it("a Duck-to-Duck post without a summary is summarised into a card and posted once", async () => {
    process.env.SQUEAK_ROOM_CARDS = "on";
    const m = model([JSON.stringify(GOOD)]);
    const store = new NativeStore(":memory:");
    const dir = "/tmp";
    store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
    const room = new Room({ store, ownerName: () => "Sam", members: () => 1, summaryWriters: [m.writer] });
    const mk = (title: string) => {
      const s = store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title });
      room.setDuck(s.id, { name: title });
      return s;
    };
    const a = mk("Pip");
    const b = mk("Wren");
    const updated = new Promise<void>((resolve) => room.on("post-updated", () => resolve()));
    const row = room.agentPost(a, { kind: "message", toSessionId: b.id, text: MESSAGE, noWake: true })!;
    await updated;
    const fresh = store.roomPostById(row.id)!;
    expect(fresh.summary).toBe(GOOD.headline);
    expect(JSON.parse(fresh.card!)).toMatchObject({ headline: GOOD.headline, details: MESSAGE });
    expect(fresh.text).toBe(MESSAGE);
  });
});
