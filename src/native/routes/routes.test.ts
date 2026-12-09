import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { composeForTest } from "../../test-support/compose.js";
import type { SessionHost } from "../host.js";
import type { NativeServer } from "../server.js";

import { expectRouteTable, expectTokenGated } from "../../shared/route-coverage.test-fixture.js";
import { registerCanvasRoutes } from "./canvases.js";
import { registerDuckRoutes } from "./ducks.js";
import { NativeRoutes } from "./http-adapter.js";
import { registerPondDataRoutes } from "./pond-data.js";
import { registerProjectRoutes } from "./projects.js";
import { registerRoomRoutes } from "./room.js";
import { registerAttentionRoutes } from "./attention.js";
import { NATIVE_ROUTES } from "./route-list.test-fixture.js";
import { registerSessionRoutes } from "./sessions.js";
import { registerSettingsRoutes } from "./settings.js";
import { registerStreamRoutes } from "./streams.js";
import { registerTaskRoutes } from "./tasks.js";
import { registerUtilityRoutes } from "./utility.js";

// Handlers only touch their deps when a request reaches them, so the table can be built without a host.
function build(): NativeRoutes {
  const routes = new NativeRoutes({
    token: () => "secret",
    readBody: async () => ({}),
  });
  registerSessionRoutes(routes, {} as never);
  registerDuckRoutes(routes, {} as never);
  registerProjectRoutes(routes, {} as never);
  registerRoomRoutes(routes, {} as never);
  registerAttentionRoutes(routes, {} as never);
  registerTaskRoutes(routes, {} as never);
  registerCanvasRoutes(routes, {} as never);
  registerPondDataRoutes(routes, {} as never);
  registerSettingsRoutes(routes, {} as never);
  registerStreamRoutes(routes, {} as never);
  registerUtilityRoutes(routes, {} as never);
  return routes;
}

describe("NativeServer route table", () => {
  it("pins every route, method and access level", () => {
    expectRouteTable(
      build().router,
      NATIVE_ROUTES.filter((r) => r.via === "router").map((r) => r.route),
    );
  });

  it("refuses every route without the token", async () => {
    await expectTokenGated(build().router);
  });

  it("accepts the token and serves the same id the ladder read, escapes and all", async () => {
    const routes = new NativeRoutes({ token: () => "secret", readBody: async () => ({}) });
    let seen: string | undefined;
    routes.route("GET", "/native/sessions/:id", (call) => {
      seen = call.params.id;
      return { status: 200, kind: "json", value: {} };
    });
    const written: Array<{ status: number; headers: unknown; body: string }> = [];
    const res = {
      writeHead: (status: number, headers?: unknown) => ({
        end: (body = "") => void written.push({ status, headers, body }),
      }),
    };
    const req = { url: "/native//sessions/%41%2Fb/", method: "GET", headers: { "x-squeak-token": "secret" } };
    expect(await routes.dispatch(req as never, res as never)).toBe(true);
    expect(seen).toBe("%41%2Fb");
    expect(written).toEqual([{ status: 200, headers: { "content-type": "application/json" }, body: "{}" }]);
    // No route for this method: nothing is written and the caller's ladder carries on.
    expect(await routes.dispatch({ ...req, method: "DELETE" } as never, res as never)).toBe(false);
    expect(written).toHaveLength(1);
  });

  it("rethrows a handler's error for the server's own mapper", async () => {
    const routes = new NativeRoutes({ token: () => "secret", readBody: async () => ({}) });
    const boom = new Error("boom");
    routes.route("GET", "/native/x", () => {
      throw boom;
    });
    const req = { url: "/native/x", method: "GET", headers: { "x-squeak-token": "secret" } };
    await expect(routes.dispatch(req as never, {} as never)).rejects.toBe(boom);
  });
});

describe("NativeServer over HTTP", () => {
  let server: NativeServer;
  let host: SessionHost;
  let port: number;
  beforeAll(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-cover-"));
    const graph = composeForTest({
      dir,
      routines: false,
      commandsHome: dir,
      workspaces: { squeakRoot: path.join(dir, "ws") },
      host: { runnerFactory: () => ({}) as never },
    });
    host = graph.host;
    server = graph.server;
    port = await server.start();
  });
  afterAll(async () => {
    await server.stop();
    await host.stop();
  });

  function status(method: string, url: string): Promise<{ status: number; cors: boolean }> {
    return new Promise((resolve, reject) => {
      const r = http.request({ host: "127.0.0.1", port, path: url, method }, (res) => {
        res.resume();
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            cors: Object.keys(res.headers).some((h) => h.startsWith("access-control-")),
          }),
        );
      });
      r.on("error", reject);
      r.end();
    });
  }

  it("refuses every listed route without its credential, with no CORS header", async () => {
    const open: string[] = [];
    for (const { route } of NATIVE_ROUTES) {
      const [method, pattern] = route.split(" ") as [string, string];
      const url = pattern.replace(/\/\*\*$/, "/x/y").replace(/:[A-Za-z0-9_]+/g, "x");
      const reply = await status(method === "ANY" ? "GET" : method, url);
      if (reply.status !== 401 || reply.cors)
        open.push(`${route} answered ${reply.status}${reply.cors ? " with CORS" : ""}`);
    }
    expect(open).toEqual([]);
  });
});
