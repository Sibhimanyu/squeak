// The login function's hosted-login lookup rides out a Catalyst 429 ("Concurrency limit reached for the feature COMPONENT")
// with short, jittered retries; the API server never retries inside a request (it answers 503 busy, see usage.test.ts).
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const fn = new URL("../functions/squeak_cli/", import.meta.url).pathname;
const { withRetry } = require(`${fn}retry.js`);

const limit = () =>
  Object.assign(new Error("Concurrency limit reached for the feature COMPONENT"), { statusCode: 429 });
const fast = { sleep: async () => undefined, random: () => 0.5 };

describe("withRetry", () => {
  it("retries a transient failure with growing, jittered delays and returns the first success", async () => {
    const waits: number[] = [];
    let calls = 0;
    const r = await withRetry(
      async () => {
        if (++calls < 3) throw limit();
        return "ok";
      },
      { delays: [100, 400], sleep: async (ms: number) => void waits.push(ms), random: () => 0.5 },
    );
    expect(r).toBe("ok");
    expect(calls).toBe(3);
    expect(waits).toEqual([100, 400]);
  });

  it("throws the last transient error when the retries run out, and a plain error at once", async () => {
    let calls = 0;
    await expect(
      withRetry(
        async () => {
          calls++;
          throw limit();
        },
        { ...fast, delays: [1, 1] },
      ),
    ).rejects.toMatchObject({ statusCode: 429 });
    expect(calls).toBe(3);
    calls = 0;
    await expect(
      withRetry(async () => {
        calls++;
        throw new Error("DUPLICATE_VALUE");
      }, fast),
    ).rejects.toThrow("DUPLICATE_VALUE");
    expect(calls).toBe(1);
  });
});
