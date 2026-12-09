import { describe, expect, it, vi } from "vitest";

import {
  fetchClaudeUsage,
  parseRetryAfter,
  parseUsage,
  USAGE_MAX_BYTES,
  USAGE_URL,
  type ClaudeUsageOutcome,
} from "./claude-usage-api.js";

const SECRET = "sk-ant-oat01-SECRET-TOKEN";
const NOW = Date.parse("2026-10-19T09:00:00.000Z");
const OK_BODY = {
  five_hour: { utilization: 37.5, resets_at: "2026-10-19T12:00:00.000Z" },
  seven_day: { utilization: 5, resets_at: "2026-10-24T12:00:00+00:00" },
};

function json(body: unknown, init: ResponseInit = {}): Response {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), { status: 200, ...init });
}

function run(fetchImpl: (...args: Parameters<typeof fetch>) => Promise<Response>, timeoutMs = 10_000) {
  const spy = vi.fn(fetchImpl);
  const promise = fetchClaudeUsage({
    resolveCredentials: async () => ({ ok: true, accessToken: SECRET }),
    fetch: spy as unknown as typeof fetch,
    timeoutMs,
    now: () => NOW,
  });
  return { spy, promise };
}

function expectFailure(r: ClaudeUsageOutcome): asserts r is Extract<ClaudeUsageOutcome, { ok: false }> {
  expect(r.ok).toBe(false);
  expect(JSON.stringify(r)).not.toContain(SECRET);
}

describe("fetchClaudeUsage", () => {
  it("sends the authenticated GET without following redirects and maps 0–100 to 0–1", async () => {
    const { spy, promise } = run(async () => json(OK_BODY));
    expect(await promise).toEqual({
      ok: true,
      fiveHour: { utilization: 0.375, resetsAt: "2026-10-19T12:00:00.000Z" },
      sevenDay: { utilization: 0.05, resetsAt: "2026-10-24T12:00:00.000Z" },
    });
    const [url, init] = spy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(USAGE_URL);
    expect(init.method).toBe("GET");
    expect(init.redirect).toBe("error");
    expect(init.headers).toEqual({
      Authorization: `Bearer ${SECRET}`,
      "anthropic-beta": "oauth-2025-04-20",
      Accept: "application/json",
    });
    expect(init.body).toBeUndefined();
  });

  it("fails on a credential problem without making a request", async () => {
    const spy = vi.fn();
    const r = await fetchClaudeUsage({
      resolveCredentials: async () => ({ ok: false, error: "Claude Code is not signed in on this Mac." }),
      fetch: spy as unknown as typeof fetch,
    });
    expect(r).toEqual({ ok: false, error: "Claude Code is not signed in on this Mac." });
    expect(spy).not.toHaveBeenCalled();
  });

  it.each([401, 403])("explains %i without quoting the body", async (status) => {
    const { promise } = run(async () => json(`{"error":"${SECRET}"}`, { status }));
    const r = await promise;
    expectFailure(r);
    expect(r.retryAfterMs).toBeUndefined();
  });

  it("reads Retry-After seconds on a 429, longer than a minute", async () => {
    const { promise } = run(async () => json("{}", { status: 429, headers: { "retry-after": "300" } }));
    const r = await promise;
    expectFailure(r);
    expect(r.retryAfterMs).toBe(300_000);
  });

  it.each([401, 403, 429, 500])("cancels the unread body of a %i", async (status) => {
    const cancel = vi.fn();
    const body = new ReadableStream({ pull: () => undefined, cancel });
    const { promise } = run(async () => new Response(body, { status }));
    expectFailure(await promise);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("aborts at the timeout", async () => {
    const { promise } = run(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
      20,
    );
    const r = await promise;
    expectFailure(r);
    expect(r.error).toMatch(/in time/);
  });

  it("refuses a response larger than the bound, declared or streamed", async () => {
    const big = "x".repeat(USAGE_MAX_BYTES + 1);
    const declared = await run(async () => json(big, { headers: { "content-length": String(big.length) } })).promise;
    expectFailure(declared);
    const streamed = await run(async () => {
      const res = json(big);
      res.headers.delete("content-length");
      return res;
    }).promise;
    expectFailure(streamed);
  });
});

describe("parseUsage", () => {
  it("keeps a null or absent window null instead of inventing zero", () => {
    expect(parseUsage(JSON.stringify({ five_hour: OK_BODY.five_hour, seven_day: null }))).toMatchObject({
      ok: true,
      sevenDay: null,
    });
    expect(parseUsage(JSON.stringify({ seven_day: OK_BODY.seven_day }))).toMatchObject({ ok: true, fiveHour: null });
  });
});

describe("parseUsage with an unavailable window", () => {
  const five = OK_BODY.five_hour;
  const expected = { ok: true, fiveHour: { utilization: 0.375, resetsAt: "2026-10-19T12:00:00.000Z" }, sevenDay: null };

  it("keeps a good five_hour when seven_day is idle with a null reset time", () => {
    expect(parseUsage(JSON.stringify({ five_hour: five, seven_day: { utilization: 0, resets_at: null } }))).toEqual(
      expected,
    );
  });

  it("reports no fresh reading when every window is unavailable", () => {
    const r = parseUsage(
      JSON.stringify({ five_hour: { utilization: 0, resets_at: null }, seven_day: { utilization: null } }),
    );
    expect(r).toMatchObject({ ok: false });
    expect(JSON.stringify(r)).toMatch(/no fresh reading/);
  });
});

describe("parseRetryAfter", () => {
  it("ignores garbage and caps absurd values", () => {
    expect(parseRetryAfter(null, NOW)).toBeUndefined();
    expect(parseRetryAfter("soon", NOW)).toBeUndefined();
    expect(parseRetryAfter("99999999999", NOW)).toBe(24 * 60 * 60 * 1000);
  });
});
