// Catalyst's 429 "Concurrency limit reached for the feature COMPONENT" (seen live 2026-12-04): retried in one place (retry.js),
// then answered 503 busy with Retry-After, never 500 and never "signed out".
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const fn = new URL("../functions/squeak_relay/", import.meta.url).pathname;
const { isTransient, withRetry, createGate, failureLine } = require(`${fn}retry.js`);
const { createRelay } = require(`${fn}handler.js`);
const { createPeople } = require(`${fn}people.js`);
const { createMemoryTables } = require(`${fn}people-memory.js`);
const schema = require(`${fn}people-schema.json`);
const scoped = require(`${fn}scoped.js`);

const limit = () =>
  Object.assign(new Error("Concurrency limit reached for the feature COMPONENT"), { statusCode: 429 });
const fast = { sleep: async () => undefined, random: () => 0.5 };

describe("isTransient", () => {
  it("is true for 429, 5xx, network errors and the concurrency message; false for the rest", () => {
    expect(isTransient(limit())).toBe(true);
    expect(isTransient({ status: 503 })).toBe(true);
    expect(isTransient({ code: 500 })).toBe(true);
    expect(isTransient({ code: "ECONNRESET" })).toBe(true);
    expect(isTransient(new Error("fetch failed"))).toBe(true);
    expect(isTransient(new Error("Concurrency limit reached"))).toBe(true);
    expect(isTransient({ status: 404 })).toBe(false);
    expect(isTransient(new Error("DUPLICATE_VALUE"))).toBe(false);
    expect(isTransient(null)).toBe(false);
  });
});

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

describe("createGate", () => {
  it("never runs more than max calls at once and finishes them all", async () => {
    const gate = createGate({ max: 2, ...fast });
    let running = 0;
    let peak = 0;
    const work = async () => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      return 1;
    };
    const all = await Promise.all(Array.from({ length: 7 }, () => gate.run(work)));
    expect(all).toHaveLength(7);
    expect(peak).toBe(2);
    expect(gate.inFlight).toBe(0);
  });

  it("frees its place when a call fails", async () => {
    const gate = createGate({ max: 1, delays: [], ...fast });
    await expect(gate.run(async () => Promise.reject(new Error("x")))).rejects.toThrow("x");
    expect(await gate.run(async () => "next")).toBe("next");
  });
});

describe("failureLine", () => {
  it("names route, error, status and a clipped message, and hides long ids", () => {
    const line = failureLine(`GET /pond/${"a".repeat(40)}/x`, limit());
    expect(line).toBe("request failed: GET /pond/*/x Error 429 Concurrency limit reached for the feature COMPONENT");
    expect(failureLine("GET /x", new Error("m".repeat(500))).length).toBeLessThan(160);
  });

  it("never carries a ticket, key or token an error message echoed", () => {
    const nonce = "Zk3p9QdXw2mT7vLb4nHs8RyC1aEfGu0J";
    const key = "k9f8e7d6c5b4a39281706f5e4d3c2b1a";
    const line = failureLine(
      "POST /cliq/connect",
      new Error(
        `Duplicate value ${nonce} for key; x-key ${key}; https://cliq.zoho.in/x?zapikey=1001.abc.def&n=1 token=abc123`,
      ),
    );
    expect(line).not.toContain(nonce);
    expect(line).not.toContain(key);
    expect(line).not.toContain("1001.abc");
    expect(line).not.toContain("abc123");
    expect(line).toContain("POST /cliq/connect Error");
  });
});

describe("the relay when Catalyst is busy", () => {
  it("answers 503 {error:busy} with Retry-After and logs one line without the token", async () => {
    const logs: string[] = [];
    const handle = createRelay({
      key: "k".repeat(43),
      store: {
        ready: async () => true,
        get: async () => {
          throw limit();
        },
        put: async () => undefined,
        del: async () => undefined,
        list: async () => {
          throw limit();
        },
        claim: async () => true,
        range: async () => {
          throw limit();
        },
      },
      people: createPeople({ tables: createMemoryTables(schema) }),
      currentUser: async () => null,
      log: (s: string) => void logs.push(s),
    });
    const token = scoped.issueAppToken("k".repeat(43), "u1", "pat@example.com", Date.now(), 60_000).token as string;
    let status = 0;
    let body = "";
    let headers: Record<string, string> = {};
    await handle(
      { method: "GET", url: "/account/overview", headers: { "x-squeak-account": token } },
      {
        writeHead: (code: number, h: Record<string, string>) => {
          status = code;
          headers = h;
        },
        end: (b?: string) => void (body = b ?? ""),
      },
    );
    expect(status).toBe(503);
    expect(JSON.parse(body)).toEqual({ error: "busy" });
    expect(headers["Retry-After"]).toBe("2");
    expect(logs).toEqual([
      "request failed: GET /account/overview Error 429 Concurrency limit reached for the feature COMPONENT",
    ]);
    expect(logs.join()).not.toContain(token);
  });
});
