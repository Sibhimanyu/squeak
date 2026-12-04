import http from "node:http";
import type { AddressInfo } from "node:net";
import assert from "node:assert";
import { afterEach, describe, expect, it } from "vitest";

import { CatalystStore } from "./catalyst-store.js";

const KEY = "relay-key-relay-key-1234";
const POND_TOKEN = "pm.pond.member.9999999999.mac";

interface Fake {
  url: string;
  docs: Map<string, unknown>;
  requests: string[];
  tokenBodies: Array<Record<string, unknown>>;
  stop(): Promise<void>;
}

/** An in-process stand-in for the `squeak_relay` function: the contract's routes, key-checked. */
async function fakeRelay(): Promise<Fake> {
  const docs = new Map<string, unknown>();
  const requests: string[] = [];
  const tokenBodies: Array<Record<string, unknown>> = [];
  const server = http.createServer((req, res) => {
    const url = new URL((req.url ?? "/").replace("/server/squeak_relay", ""), "http://relay");
    requests.push(`${req.method} ${url.pathname}`);
    const asKey = req.headers["x-squeak-relay"] === KEY;
    const asPond = req.headers["x-squeak-pond-token"] === POND_TOKEN && !req.headers["x-squeak-relay"];
    // A pond token opens documents and the pond's own stream, never the store-wide `/token`.
    if (!asKey && !(asPond && url.pathname !== "/token")) {
      res.writeHead(401);
      return void res.end();
    }
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>) : {};
      const path = url.searchParams.get("path") ?? "";
      const json = (status: number, value: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(value));
      };
      if (url.pathname === "/doc" && req.method === "GET") {
        return docs.has(path) ? json(200, { doc: docs.get(path) }) : (res.writeHead(404), void res.end());
      }
      if (url.pathname === "/doc" && req.method === "PUT") {
        docs.set(path, body.doc);
        return void (res.writeHead(204), res.end());
      }
      if (url.pathname === "/doc" && req.method === "DELETE") {
        docs.delete(path);
        return void (res.writeHead(204), res.end());
      }
      if (url.pathname === "/list") {
        const prefix = `${url.searchParams.get("prefix")}/`;
        const items = [...docs]
          .filter(([p]) => p.startsWith(prefix))
          .map(([p, doc]) => ({ id: p.slice(prefix.length), doc }));
        return json(200, { items });
      }
      if (url.pathname === "/token") {
        tokenBodies.push(body);
        return json(200, { url: "in1-dms.zoho.in", key: "tk", wssId: `w-${String(body.name)}` });
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/server/squeak_relay`,
    docs,
    requests,
    tokenBodies,
    stop: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const relays: Fake[] = [];
afterEach(async () => {
  while (relays.length) await relays.pop()!.stop();
});

async function until(condition: () => boolean, ms = 3000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe("CatalystStore documents", () => {
  it("gets, sets, lists and deletes through the relay with the key header", async () => {
    const relay = await fakeRelay();
    relays.push(relay);
    const store = new CatalystStore({ baseUrl: relay.url, relayKey: KEY });
    expect(await store.get("channels/abc/state/x")).toBeNull();
    await store.set("channels/abc/state/x", { box: "b1", sig: "s", device: "d", at: 5.9 });
    expect(relay.docs.get("channels/abc/state/x")).toEqual({ box: "b1", sig: "s", device: "d", at: 5 });
    await store.set("channels/abc/state/y", { box: "b2" });
    expect(await store.get("channels/abc/state/x")).toEqual({ box: "b1", sig: "s", device: "d", at: 5 });
    const list = await store.list("channels/abc/state");
    expect(list.map((item) => item.id).sort()).toEqual(["x", "y"]);
    await store.delete("channels/abc/state/x");
    await store.delete("channels/abc/state/x");
    expect(await store.get("channels/abc/state/x")).toBeNull();
  });

  it("fails with a fixed sentence, never the body, on a wrong key", async () => {
    const relay = await fakeRelay();
    relays.push(relay);
    const store = new CatalystStore({ baseUrl: relay.url, relayKey: "wrong-wrong-wrong-1234" });
    await expect(store.get("channels/abc/state/x")).rejects.toThrow("catalyst get failed: 401");
  });
});

describe("CatalystStore with a pond token", () => {
  it("sends the token instead of the relay key, and reads and writes through it", async () => {
    const relay = await fakeRelay();
    relays.push(relay);
    const seen: Array<Record<string, string>> = [];
    const store = new CatalystStore({
      baseUrl: relay.url,
      pondToken: POND_TOKEN,
      fetch: async (url, init) => {
        seen.push(init?.headers as Record<string, string>);
        return fetch(url, init);
      },
    });
    await store.set("channels/abc/joins/r1", { box: "b", sig: "s", device: "d", at: 1 });
    expect(await store.get("channels/abc/joins/r1")).toMatchObject({ box: "b" });
    expect((await store.list("channels/abc/joins")).map((i) => i.id)).toEqual(["r1"]);
    expect(seen.every((h) => h["x-squeak-pond-token"] === POND_TOKEN && !("x-squeak-relay" in h))).toBe(true);
  });

  it("is refused when the token is wrong, and needs exactly one credential", async () => {
    const relay = await fakeRelay();
    relays.push(relay);
    const store = new CatalystStore({ baseUrl: relay.url, pondToken: "pm.wrong" });
    await expect(store.get("channels/abc/state/x")).rejects.toThrow("catalyst get failed: 401");
    expect(() => new CatalystStore({ baseUrl: relay.url })).toThrow(/one of them/);
    expect(() => new CatalystStore({ baseUrl: relay.url, relayKey: KEY, pondToken: POND_TOKEN })).toThrow(
      /one of them/,
    );
  });
});

describe("CatalystStore watch without squeak-live (issue #839)", () => {
  it("only polls: it opens no WebSocket and asks the relay for no stream token, for a relay key or a pond token", async () => {
    const relay = await fakeRelay();
    relays.push(relay);
    const WebSocketBefore = globalThis.WebSocket;
    const opened: string[] = [];
    globalThis.WebSocket = class {
      constructor(url: string) {
        opened.push(url);
        throw new Error("a daemon store must not open a WebSocket");
      }
    } as unknown as typeof WebSocket;
    try {
      for (const credential of [{ relayKey: KEY }, { pondToken: POND_TOKEN }]) {
        const store = new CatalystStore({ baseUrl: relay.url, ...credential, pollMs: 20 });
        const sources: string[] = [];
        const stop = store.watch("channels/abc/tcmds", (source) => sources.push(String(source)));
        await until(() => sources.filter((s) => s === "poll").length >= 2);
        expect(sources[0]).toBe("first");
        expect(sources.every((s) => s === "first" || s === "poll")).toBe(true);
        expect(store.streamHealthy()).toBe(false);
        expect(store.liveState()).toBeNull();
        stop();
        store.close();
      }
    } finally {
      globalThis.WebSocket = WebSocketBefore;
    }
    expect(opened).toEqual([]);
    expect(relay.requests).not.toContain("POST /token");
    expect(relay.requests).not.toContain("POST /pond-stream");
    expect(relay.tokenBodies).toEqual([]);
  });

  it("no longer accepts a socket factory, and the module has no stream token path", () => {
    const options = { baseUrl: "http://127.0.0.1:1", relayKey: KEY };
    // @ts-expect-error `socket` is not an option any more
    const store = new CatalystStore({ ...options, socket: () => assert.fail("must not be called") });
    store.watch("channels/abc/tcmds", () => undefined)();
    expect("token" in (store as object)).toBe(false);
    store.close();
  });

  it("stops polling once its watch is released", async () => {
    const relay = await fakeRelay();
    relays.push(relay);
    const store = new CatalystStore({ baseUrl: relay.url, relayKey: KEY, pollMs: 15 });
    let polls = 0;
    const stop = store.watch("channels/abc/tcmds", (source) => {
      if (source === "poll") polls += 1;
    });
    await until(() => polls >= 1);
    stop();
    const seen = polls;
    await new Promise((r) => setTimeout(r, 80));
    expect(polls).toBe(seen);
  });
});
