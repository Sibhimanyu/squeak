// Join and Decline on an invitation: the exact calls the web makes (#141). The same route the daemon uses.

import { describe, expect, it } from "vitest";
import { ACCOUNT_HEADER, createRelay } from "../src/relay/client.js";

interface Call {
  url: string;
  method: string | undefined;
  account: string | undefined;
}

function relayAnswering(status: number, body?: unknown): { relay: ReturnType<typeof createRelay>; calls: Call[] } {
  const calls: Call[] = [];
  const relay = createRelay("https://relay.test/", async (url, init) => {
    calls.push({
      url,
      method: init?.method,
      account: (init?.headers as Record<string, string> | undefined)?.[ACCOUNT_HEADER],
    });
    return new Response(body === undefined ? null : JSON.stringify(body), { status });
  });
  return { relay, calls };
}

describe("relay.respond: POST /account/invitations/<id>/join|decline", () => {
  it("join posts to the join route with the account token and returns the Pond", async () => {
    const { relay, calls } = relayAnswering(200, { pondId: "pond-1" });
    expect(await relay.respond("tok", "inv 1", "join")).toEqual({ status: "ok", pondId: "pond-1" });
    expect(calls).toEqual([
      { url: "https://relay.test/account/invitations/inv%201/join", method: "POST", account: "tok" },
    ]);
  });

  it("decline posts to the decline route", async () => {
    const { relay, calls } = relayAnswering(204);
    expect(await relay.respond("tok", "inv-2", "decline")).toEqual({ status: "ok", pondId: null });
    expect(calls[0]).toEqual({
      url: "https://relay.test/account/invitations/inv-2/decline",
      method: "POST",
      account: "tok",
    });
  });

  it("a refusal carries the relay's sentence and the state it names", async () => {
    const { relay } = relayAnswering(409, {
      error: "state",
      invitation: { state: "withdrawn" },
      message: "Withdrawn.",
    });
    expect(await relay.respond("tok", "inv-3", "join")).toEqual({
      status: "refused",
      why: "withdrawn",
      message: "Withdrawn.",
    });
  });

  it("a 401 signs out and any other status fails", async () => {
    expect(await relayAnswering(401).relay.respond("tok", "i", "join")).toEqual({ status: "unauthorized" });
    expect(await relayAnswering(500).relay.respond("tok", "i", "decline")).toEqual({ status: "failed" });
  });
});
