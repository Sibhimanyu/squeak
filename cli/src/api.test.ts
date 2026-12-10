import { describe, expect, it } from "vitest";
import { createApi } from "./api.js";
import { defaultCtx } from "./context.js";
import { makeWorld } from "./world.test-support.js";

describe("the relay client", () => {
  it("retries a busy answer three times, waiting what Retry-After says, then gives the answer", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return calls <= 3
        ? new Response("{}", { status: 503, headers: { "retry-after": "2" } })
        : new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;
    const w = makeWorld({}, fetchImpl);
    const c = w.ctx(w.home);
    const slept: number[] = [];
    const api = createApi({ ...defaultCtx(), ...c, sleep: async (ms: number) => void slept.push(ms) });
    const r = await api.call("GET", "/cli/me");
    expect(r.body).toEqual({ ok: true });
    expect(slept).toEqual([2000, 2000, 2000]);
  });

  it("gives up with a plain sentence after the third retry", async () => {
    const fetchImpl = (async () => new Response("{}", { status: 503 })) as typeof fetch;
    const w = makeWorld({}, fetchImpl);
    const api = createApi({ ...defaultCtx(), ...w.ctx(w.home) });
    await expect(api.call("GET", "/cli/me")).rejects.toMatchObject({ code: "busy" });
  });
});
