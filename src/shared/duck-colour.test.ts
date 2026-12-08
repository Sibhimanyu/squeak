import { describe, expect, it } from "vitest";
import {
  DUCK_IMAGE_BASE,
  DUCK_PALETTE,
  DUCK_VECTORS,
  duckColourOf,
  duckHex,
  duckImageUrl,
  duckIndexOf,
} from "./duck-colour.js";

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

  it("hashes FNV-1a over UTF-8 bytes, 32-bit", () => {
    expect(duckIndexOf("")).toBe(2166136261 % 11);
    expect(duckIndexOf("é")).toBe(duckIndexOf("é"));
    expect(duckIndexOf("a")).toBe(DUCK_PALETTE.findIndex((c) => c.name === "indigo"));
  });

  it("renders the palette as Swift hsb does", () => {
    expect(duckHex("red")).toBe("#CC3D49");
    expect(duckHex("blue")).toBe("#3D6DCC");
    expect(duckHex("blue", true)).not.toBe(duckHex("blue"));
  });

  it("builds the public image URL from the seed", () => {
    expect(duckImageUrl("session-1")).toBe("https://sibhimanyu.github.io/squeak/ducks/duck-violet.png");
    expect(duckImageUrl("a")).toBe(`${DUCK_IMAGE_BASE}/duck-indigo.png`);
  });
});
