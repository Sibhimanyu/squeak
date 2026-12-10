import { describe, expect, it } from "vitest";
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

  it("405s a known path with another method and lists Allow", async () => {
    const reply = await build().handle(req("PUT", "/control/things/1", authed));
    expect(reply.status).toBe(405);
    expect(reply.headers.allow).toBe("DELETE, GET");
  });

  it("a wrong method on an all-gated path does not reveal the route to a caller without credentials", async () => {
    const reply = await build().handle(req("PUT", "/control/things/1"));
    expect(reply.status).toBe(401);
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
});

describe("Router: body handling", () => {
  it("parses JSON, hands the schema's value to the handler", async () => {
    const reply = await build().handle(req("POST", "/control/things", { ...authed, body: '{"name":"x"}' }));
    expect(reply.status).toBe(201);
    expect(JSON.parse(reply.body)).toEqual({ name: "x" });
  });

  it("413s a body over the cap, counted in UTF-8 bytes", async () => {
    const router = build();
    const ok = `{"a":"${"x".repeat(20)}"}`; // 26 bytes
    expect((await router.handle(req("POST", "/control/things", { ...authed, body: ok }))).status).toBe(201);
    const wide = `{"a":"${"é".repeat(16)}"}`; // 25 characters, 41 bytes
    expect(wide.length).toBeLessThan(32);
    expect((await router.handle(req("POST", "/control/things", { ...authed, body: wide }))).status).toBe(413);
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
});
