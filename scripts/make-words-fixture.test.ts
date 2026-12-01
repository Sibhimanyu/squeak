import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { buildWordsFixture, WORDS_FIXTURE } from "./make-words-fixture.js";

describe("make-words-fixture", () => {
  it("the checked-in fixture is current (regenerate: npx tsx scripts/make-words-fixture.ts)", () => {
    expect(readFileSync(WORDS_FIXTURE, "utf8")).toBe(buildWordsFixture());
  });
});
