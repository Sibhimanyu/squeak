import { describe, expect, it } from "vitest";

import { collectRailAddons } from "./rail-addons.js";

describe("collectRailAddons", () => {
  it("keeps the entries sources report, in order, and skips a source that has none", () => {
    expect(
      collectRailAddons([
        () => ({ id: "a", title: "A", ready: true }),
        () => null,
        () => ({ id: "b", title: "B", ready: false }),
      ]),
    ).toEqual([
      { id: "a", title: "A", ready: true },
      { id: "b", title: "B", ready: false },
    ]);
  });

  it("leaves out a source that throws and a second entry with the same id", () => {
    expect(
      collectRailAddons([
        () => {
          throw new Error("boom");
        },
        () => ({ id: "a", title: "A", ready: true }),
        () => ({ id: "a", title: "Again", ready: false }),
      ]),
    ).toEqual([{ id: "a", title: "A", ready: true }]);
  });
});
