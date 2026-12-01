import { describe, expect, it } from "vitest";

import { expectRouteTable, expectTokenGated } from "../../shared/route-coverage.test-fixture.js";
import { registerDuckRoutes } from "./ducks.js";
import { NativeRoutes } from "./http-adapter.js";
import { registerProjectRoutes } from "./projects.js";
import { registerRoomRoutes } from "./room.js";
import { registerSessionRoutes } from "./sessions.js";
import { registerTaskRoutes } from "./tasks.js";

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
  registerTaskRoutes(routes, {} as never);
  return routes;
}

describe("NativeServer route table", () => {
  it("pins every route, method and access level", () => {
    expectRouteTable(
      build().router,
      [
        "GET /native/projects/:id/ducks",
        "POST /native/projects/:id/ducks",
        "PATCH /native/ducks/:id",
        "DELETE /native/ducks/:id",
        "POST /native/ducks/:id/state",
        "POST /native/ducks/:id/place",
        "PATCH /native/sessions/:id/duck",
        "POST /native/sessions/:id/state",
        "GET /native/sessions",
        "POST /native/sessions",
        "GET /native/sessions/:id",
        "GET /native/sessions/:id/commands",
        "GET /native/sessions/:id/ducklings/:duckling",
        "GET /native/sessions/:id/messages",
        "POST /native/sessions/:id/messages",
        "POST /native/sessions/:id/recover-stream",
        "GET /native/sessions/:id/timeline",
        "GET /native/sessions/:id/turns/:turnId",
        "POST /native/sessions/:id/warm",
        "POST /native/sessions/:id/keep-waiting",
        "POST /native/sessions/:id/compact",
        "POST /native/sessions/:id/dismiss-error",
        "POST /native/sessions/:id/retry",
        "POST /native/sessions/:id/handoff-draft",
        "POST /native/sessions/:id/handoff",
        "POST /native/sessions/:id/title",
        "POST /native/sessions/:id/archive",
        "POST /native/sessions/:id/unarchive",
        "POST /native/sessions/:id/model",
        "GET /native/sessions/:id/requests",
        "GET /native/sessions/:id/comments",
        "POST /native/sessions/:id/comments",
        "POST /native/sessions/:id/comments/:commentId/resolve",
        "GET /native/sessions/:id/rules",
        "DELETE /native/sessions/:id/rules/:ruleId",
        "GET /native/sessions/:id/pending",
        "DELETE /native/sessions/:id/pending/:queued",
        "PATCH /native/sessions/:id/pending/:queued",
        "POST /native/sessions/:id/pending/:queued/steer",
        "POST /native/sessions/:id/pending/:queued/send-now",
        "GET /native/sessions/:id/queue",
        "DELETE /native/sessions/:id/queue/:queued",
        "PATCH /native/sessions/:id/queue/:queued",
        "POST /native/sessions/:id/queue/:queued/steer",
        "GET /native/sessions/:id/turns",
        "POST /native/sessions/:id/revert",
        "POST /native/sessions/:id/fork",
        "POST /native/sessions/:id/edit",
        "GET /native/sessions/:id/git",
        "POST /native/sessions/:id/actions/:action",
        "GET /native/projects",
        "POST /native/projects",
        "POST /native/projects/clone",
        "GET /native/pond-streams",
        "GET /native/projects/:id/changes",
        "GET /native/projects/:id/threads",
        "GET /native/projects/:id/history",
        "POST /native/projects/:id/history",
        "POST /native/projects/:id/git-pond",
        "GET /native/projects/:id/branches",
        "GET /native/projects/:id/pulls",
        "GET /native/projects/:id/issues",
        "GET /native/projects/:id/suggest-stream",
        "GET /native/projects/:id/room/moments",
        "GET /native/projects/:id/room",
        "POST /native/projects/:id/room",
        "POST /native/projects/:id/room/tasks",
        "POST /native/projects/:id/room/tasks/:taskId",
      ].map((line) => {
        const [method, ...rest] = line.split(" ");
        return `${method} ${rest.join(" ")} token`;
      }),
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
