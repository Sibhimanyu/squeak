import { describe, expect, it } from "vitest";
import { DUCK_PALETTE, DUCK_VECTORS, duckColourOf } from "./duck-colour.js";

describe("duck colour (port of Swift ThreadDuck)", () => {
  it("matches every Swift cross-surface vector", () => {
    expect(DUCK_VECTORS).toHaveLength(5);
    for (const [id, colour] of DUCK_VECTORS) expect(duckColourOf(id), id).toBe(colour);
  });

  it("keeps the palette order of the Mac", () => {
    expect(DUCK_PALETTE.map((c) => c.name)).toEqual([
      "red",
      "coral",
      "lime",
      "green",
      "teal",
      "cyan",
      "blue",
      "indigo",
      "violet",
      "purple",
      "pink",
    ]);
  });
});
