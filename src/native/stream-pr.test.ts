import { describe, expect, it } from "vitest";

import { streamPrOf } from "./pond-streams.js";

describe("streamPrOf", () => {
  it("keeps GitHub's merge time so a squash-merged Stream can be auto-cleaned", () => {
    const pr = streamPrOf({
      number: 7,
      state: "merged",
      checks: "passing",
      url: "https://example.test/pull/7",
      mergedAt: 1_700_000_000_000,
    });
    expect(pr).toEqual({
      number: 7,
      state: "merged",
      checks: "passing",
      url: "https://example.test/pull/7",
      mergedAt: 1_700_000_000_000,
    });
  });

  it("leaves out what GitHub did not say", () => {
    expect(streamPrOf({ number: 3, state: "open", checks: "running" })).toEqual({
      number: 3,
      state: "open",
      checks: "running",
    });
  });
});
