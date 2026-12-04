import http from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import { getRetryingStaleSocket } from "./host-load-driver.test-fixture.js";

let server: http.Server | undefined;
afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

async function serve(handler: http.RequestListener): Promise<{ port: number; token: string }> {
  server = http.createServer(handler);
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return { port: (server.address() as AddressInfo).port, token: "t" };
}

describe("getRetryingStaleSocket", () => {
  it("retries once when the server resets the connection, as a keep-alive reuse race does", async () => {
    let calls = 0;
    const h = await serve((req, res) => {
      calls += 1;
      if (calls === 1) return req.socket.destroy();
      res.end("ok");
    });
    const r = await getRetryingStaleSocket(h, "/x");
    expect(r.status).toBe(200);
    expect(calls).toBe(2);
  });

  it("does not hide a route that keeps failing", async () => {
    const h = await serve((req) => req.socket.destroy());
    await expect(getRetryingStaleSocket(h, "/x")).rejects.toThrow();
  });

  it("does not retry a 5xx", async () => {
    let calls = 0;
    const h = await serve((_req, res) => {
      calls += 1;
      res.statusCode = 500;
      res.end();
    });
    expect((await getRetryingStaleSocket(h, "/x")).status).toBe(500);
    expect(calls).toBe(1);
  });
});
