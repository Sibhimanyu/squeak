import { describe, expect, it } from "vitest";
import { expectRouteTable, expectTokenGated } from "./route-coverage.test-fixture.js";
import { HttpError, Router, json, type RouteRequest } from "./router.js";

const req = (method: string, path: string, over: Partial<RouteRequest> = {}): RouteRequest => ({
  method,
  path,
  headers: {},
  body: null,
  ...over,
});
const authed = { headers: { authorization: "Bearer good" } };

function build(): Router {
  const router = new Router({
    authenticators: { token: (r) => r.headers["authorization"] === "Bearer good" },
    maxBodyBytes: 32,
  });
  router.route("GET", "/state", { auth: "none" }, () => json({ ok: true }));
  router.route("GET", "/control/things/:id", { auth: "token" }, (ctx) =>
    json({ id: ctx.params.id, q: ctx.query.get("q") }),
  );
  router.route(
    "POST",
    "/control/things",
    {
      auth: "token",
      body: (value) => {
        if (typeof value !== "object" || value === null || Array.isArray(value)) {
          throw new HttpError(400, "not an object");
        }
        return value as { name?: string };
      },
    },
    (ctx) => json({ name: ctx.body.name ?? null }, 201),
  );
  router.route("DELETE", "/control/things/:id", { auth: "owner" }, () => json(null));
  router.route("GET", "/control/boom", { auth: "token" }, () => {
    throw new Error("secret detail");
  });
  router.route("GET", "/control/teapot", { auth: "token" }, () => {
    throw new HttpError(418, "short and stout");
  });
  return router;
}

describe("Router: matching", () => {
  it("answers a matching route and passes params and query", async () => {
    const reply = await build().handle(req("GET", "/control/things/a%20b?q=1", authed));
    expect(reply.status).toBe(200);
    expect(JSON.parse(reply.body)).toEqual({ id: "a b", q: "1" });
  });

  it("404s an unknown path, a trailing slash and a longer path", async () => {
    const router = build();
    for (const p of ["/nope", "/state/", "/state/x", "/control/things/a/b"]) {
      expect((await router.handle(req("GET", p, authed))).status, p).toBe(404);
    }
  });

  it("404s an unknown path without checking credentials", async () => {
    expect((await build().handle(req("GET", "/nope"))).status).toBe(404);
  });

  it("405s a known path with another method and lists Allow", async () => {
    const reply = await build().handle(req("PUT", "/control/things/1", authed));
    expect(reply.status).toBe(405);
    expect(reply.headers.allow).toBe("DELETE, GET");
  });

  it("a wrong method on an all-gated path does not reveal the route to a caller without credentials", async () => {
    const reply = await build().handle(req("PUT", "/control/things/1"));
    expect(reply.status).toBe(401);
  });

  it("405s HEAD and OPTIONS (no implicit CORS preflight answer)", async () => {
    const router = build();
    expect((await router.handle(req("OPTIONS", "/state"))).status).toBe(405);
    expect((await router.handle(req("HEAD", "/state"))).status).toBe(405);
  });

  it("400s a malformed percent escape in a param", async () => {
    expect((await build().handle(req("GET", "/control/things/%E0%A4%A", authed))).status).toBe(400);
  });

  it("refuses a duplicate method and pattern at registration", () => {
    const router = build();
    expect(() => router.route("GET", "/state", { auth: "none" }, () => json(1))).toThrow(/duplicate/);
  });
});

describe("Router: auth is explicit", () => {
  it("401s a gated route with no or a wrong credential, and runs the handler with the right one", async () => {
    const router = build();
    expect((await router.handle(req("GET", "/control/things/1"))).status).toBe(401);
    const bad = { headers: { authorization: "Bearer bad" } };
    expect((await router.handle(req("GET", "/control/things/1", bad))).status).toBe(401);
    expect((await router.handle(req("GET", "/control/things/1", authed))).status).toBe(200);
  });

  it("fails closed: a level with no authenticator wired refuses everyone", async () => {
    // "owner" has no authenticator in build(); even a valid token does not open it.
    expect((await build().handle(req("DELETE", "/control/things/1", authed))).status).toBe(401);
  });

  it("an authenticator that throws refuses (401), never opens", async () => {
    const router = new Router({
      authenticators: {
        token: () => {
          throw new Error("store down");
        },
      },
    });
    router.route("GET", "/x", { auth: "token" }, () => json(1));
    expect((await router.handle(req("GET", "/x"))).status).toBe(401);
  });

  it("runs auth before reading the body", async () => {
    let parsed = false;
    const router = new Router({ authenticators: { token: () => false } });
    router.route(
      "POST",
      "/x",
      {
        auth: "token",
        body: (v) => {
          parsed = true;
          return v;
        },
      },
      () => json(1),
    );
    const reply = await router.handle(req("POST", "/x", { body: "{}" }));
    expect(reply.status).toBe(401);
    expect(parsed).toBe(false);
  });

  it("rejects a route registered without an auth level", () => {
    const router = new Router({ authenticators: {} });
    expect(() => router.route("GET", "/x", {} as never, () => json(1))).toThrow(/auth/);
  });

  it("tells the handler which level let the request in", async () => {
    const router = new Router({ authenticators: { member: () => true } });
    router.route("GET", "/m", { auth: "member" }, (ctx) => json({ auth: ctx.auth }));
    expect(JSON.parse((await router.handle(req("GET", "/m"))).body)).toEqual({ auth: "member" });
  });
});

describe("Router: body handling", () => {
  it("parses JSON, hands the schema's value to the handler", async () => {
    const reply = await build().handle(req("POST", "/control/things", { ...authed, body: '{"name":"x"}' }));
    expect(reply.status).toBe(201);
    expect(JSON.parse(reply.body)).toEqual({ name: "x" });
  });

  it("400s a missing, empty or non-JSON body when a schema is declared", async () => {
    const router = build();
    for (const body of [null, "", "   ", "{nope"]) {
      expect((await router.handle(req("POST", "/control/things", { ...authed, body }))).status, String(body)).toBe(400);
    }
  });

  it("400s with the schema's own HttpError message", async () => {
    const reply = await build().handle(req("POST", "/control/things", { ...authed, body: "[1]" }));
    expect(reply.status).toBe(400);
    expect(reply.body).toBe("not an object");
  });

  it("413s a body over the cap, counted in UTF-8 bytes", async () => {
    const router = build();
    const ok = `{"a":"${"x".repeat(20)}"}`; // 26 bytes
    expect((await router.handle(req("POST", "/control/things", { ...authed, body: ok }))).status).toBe(201);
    const wide = `{"a":"${"é".repeat(16)}"}`; // 25 characters, 41 bytes
    expect(wide.length).toBeLessThan(32);
    expect((await router.handle(req("POST", "/control/things", { ...authed, body: wide }))).status).toBe(413);
  });

  it("a per-route cap overrides the router's", async () => {
    const router = new Router({ authenticators: { token: () => true }, maxBodyBytes: 4 });
    router.route("POST", "/big", { auth: "token", body: (v) => v, maxBodyBytes: 100 }, () => json(1));
    expect((await router.handle(req("POST", "/big", { body: '{"a":"bcdefgh"}' }))).status).toBe(200);
  });

  it("ignores a body on a route that declares none", async () => {
    const reply = await build().handle(req("GET", "/state", { body: "{nope" }));
    expect(reply.status).toBe(200);
  });

  it("exposes the cap for a path so an adapter can stop reading early", () => {
    const router = build();
    expect(router.bodyLimit("POST", "/control/things")).toBe(32);
    expect(router.bodyLimit("GET", "/state")).toBe(0);
    expect(router.bodyLimit("POST", "/unknown")).toBe(0);
  });

  it("says whether a route serves an exact method and path, without answering", () => {
    const router = build();
    expect(router.matches("GET", "/control/things/7?q=1")).toBe(true);
    expect(router.matches("get", "/state")).toBe(true);
    expect(router.matches("PUT", "/state")).toBe(false);
    expect(router.matches("GET", "/state/")).toBe(false);
    expect(router.matches("GET", "/unknown")).toBe(false);
    expect(router.matches("GET", "/control/things/%zz")).toBe(false);
  });
});

describe("Router: errors and headers", () => {
  it("maps HttpError to its status and message", async () => {
    const reply = await build().handle(req("GET", "/control/teapot", authed));
    expect(reply.status).toBe(418);
    expect(reply.body).toBe("short and stout");
  });

  it("maps any other throw to a bare 500 that leaks nothing", async () => {
    const reply = await build().handle(req("GET", "/control/boom", authed));
    expect(reply.status).toBe(500);
    expect(reply.body).toBe("internal error");
  });

  it("never sets a CORS header on any answer", async () => {
    const router = build();
    const replies = [
      await router.handle(req("GET", "/state")),
      await router.handle(req("GET", "/nope")),
      await router.handle(req("PUT", "/state")),
      await router.handle(req("OPTIONS", "/state")),
      await router.handle(req("GET", "/control/things/1")),
      await router.handle(req("GET", "/control/boom", authed)),
    ];
    for (const r of replies) {
      expect(Object.keys(r.headers).filter((h) => h.toLowerCase().startsWith("access-control"))).toEqual([]);
    }
  });

  it("answers JSON with json and no-store, text errors as text", async () => {
    const router = build();
    const ok = await router.handle(req("GET", "/state"));
    expect(ok.headers["content-type"]).toBe("application/json");
    expect(ok.headers["cache-control"]).toBe("no-store");
    expect((await router.handle(req("GET", "/nope"))).headers["content-type"]).toBe("text/plain");
  });

  it("awaits an async handler", async () => {
    const router = new Router({ authenticators: {} });
    router.route("GET", "/a", { auth: "none" }, async () => json({ a: 1 }));
    expect(JSON.parse((await router.handle(req("GET", "/a"))).body)).toEqual({ a: 1 });
  });
});

describe("route-coverage helper", () => {
  it("lists every route with its access level, sorted", () => {
    expectRouteTable(build(), [
      "DELETE /control/things/:id owner",
      "GET /control/boom token",
      "GET /control/teapot token",
      "GET /control/things/:id token",
      "GET /state none",
      "POST /control/things token",
    ]);
  });

  it("iterates the table: every non-none route refuses a caller with no credential", async () => {
    await expectTokenGated(build());
  });

  it("flags a gated route that would answer without credentials", async () => {
    const router = new Router({ authenticators: { token: () => true } });
    router.route("GET", "/leaky", { auth: "token" }, () => json(1));
    await expect(expectTokenGated(router)).rejects.toThrow(/GET \/leaky/);
  });
});
