import { describe, expect, it } from "vitest";

import { buildPondFixtures, differing } from "./make-pond-fixtures.js";

describe("make-pond-fixtures", () => {
  it("is deterministic: two runs write the same bytes, and they match the checked-in fixtures", async () => {
    const first = await buildPondFixtures();
    const second = await buildPondFixtures();
    expect([...second]).toEqual([...first]);
    // Fails with the names of stale files; fix by running `npx tsx scripts/make-pond-fixtures.ts`.
    expect(differing(first)).toEqual([]);
  }, 120_000);
});
