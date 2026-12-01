import { describe, expect, it } from "vitest";

import { expectRouteTable, expectTokenGated } from "../../shared/route-coverage.test-fixture.js";
import { ControlRoutes } from "./http-adapter.js";
import { registerPowerRoutes } from "./power.js";
import { buildControlTables } from "./tables.js";
import { registerVoiceRoutes } from "./voice.js";

// Handlers only touch the control when a request reaches them, so the tables build without one.
function build<D>(register: (routes: ControlRoutes<D>) => void): ControlRoutes<D> {
  const routes = new ControlRoutes<D>({ token: () => "secret", control: () => null });
  register(routes);
  return routes;
}

describe("HookIngress power route table", () => {
  const routes = build(registerPowerRoutes);

  it("pins every route, method and access level", () => {
    expectRouteTable(routes.router, [
      "GET /control/power/rule token",
      "POST /control/power token",
      "GET /control/heat/fan-rule token",
      "GET /control/keep-awake/lid-rule token",
      "POST /control/keep-awake token",
    ]);
  });

  it("refuses every route without the token", async () => {
    await expectTokenGated(routes.router);
  });
});

describe("HookIngress voice route table", () => {
  const routes = build(registerVoiceRoutes);

  it("pins every route, method and access level", () => {
    expectRouteTable(routes.router, [
      "POST /control/voice/preview token",
      "GET /control/voice/natural/setup token",
      "POST /control/voice/natural/setup token",
      "POST /control/voice/natural/remove token",
      "GET /control/voice/busy token",
      "GET /control/voice/calls token",
      "GET /control/voice/gateway token",
      "POST /control/voice/gateway/pair token",
      "POST /control/voice/gateway/approve token",
      "POST /control/voice/gateway/claim token",
      "POST /control/voice/gateway/update token",
      "POST /control/voice/gateway/check token",
      "GET /control/voice token",
      "POST /control/voice token",
    ]);
  });

  it("refuses every route without the token", async () => {
    await expectTokenGated(routes.router);
  });

  it("leaves a path no table registered to the ladder", () => {
    const reply = { writeHead: () => expect.fail("answered"), end: () => expect.fail("answered") };
    for (const url of ["/control/voice/", "/control/voice/gateway/other", "/control/power", "/state"]) {
      expect(routes.dispatch({ url } as never, reply as never)).toBe(false);
    }
  });
});

describe("HookIngress control tables, all of them", () => {
  const tables = buildControlTables({ token: () => "secret", control: () => null });

  it("refuses every route of every table without the token", async () => {
    for (const table of [...tables.beforeAddons, ...tables.afterAddons]) await expectTokenGated(table.router);
  });

  it("leaves a path whose param does not fit to the ladder, and does not answer it", () => {
    const reply = { writeHead: () => expect.fail("answered"), end: () => expect.fail("answered") };
    const control = { sessionMessage: () => null, reply: () => Promise.resolve(null) };
    const live = buildControlTables({ token: () => "secret", control: () => control });
    const ask = (url: string): boolean =>
      [...live.beforeAddons, ...live.afterAddons].some((table) => table.dispatch({ url } as never, reply as never));
    // Too long, a dot, empty, a short task, a long device, a fourth cloud segment, a capital: none is a route.
    for (const url of [
      `/control/session/${"a".repeat(121)}/message`,
      "/control/session/a.b/message",
      "/control/session//message",
      "/control/session/s1/subagent/short/activity",
      `/control/remote/approve/${"a".repeat(65)}`,
      "/control/cloud/a/b/c",
      "/control/cloud/Sign",
      "/control/cloud/",
    ]) {
      expect(ask(url), url).toBe(false);
    }
  });

  it("refuses a pattern with a param that names no shape", () => {
    const routes = new ControlRoutes<unknown>({ token: () => "secret", control: () => null });
    expect(() => routes.route(["GET"], "/control/x/:id", () => undefined)).toThrow("needs a shape");
  });
});
