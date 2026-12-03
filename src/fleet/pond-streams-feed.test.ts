import { describe, expect, it } from "vitest";

import { PondStreamsFeed } from "./pond-streams-feed.js";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("PondStreamsFeed.reachable", () => {
  it("is true before the first fetch, false after a failed one, true again after a good one", async () => {
    let fail = true;
    let t = 0;
    const feed = new PondStreamsFeed<Record<string, number>>({
      fetch: async () => {
        if (fail) throw new Error("host down");
        return { a: 1 };
      },
      now: () => t,
    });
    expect(feed.reachable()).toBe(true);
    feed.read();
    await settle();
    expect(feed.reachable()).toBe(false);
    expect(feed.read()).toEqual({});
    fail = false;
    t += 10_000;
    feed.read();
    await settle();
    expect(feed.reachable()).toBe(true);
    expect(feed.read()).toEqual({ a: 1 });
  });
});
