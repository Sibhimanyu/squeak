import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { composeForTest } from "../test-support/compose.js";

// The Room mirror's inbound route: the daemon forwards a Cliq record here; with no mirror running it is a 404.
async function serve(mirrorInbound?: (b: Record<string, unknown>) => Record<string, unknown> | null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mirror-route-"));
  const tokenPath = path.join(dir, "hook-token");
  const graph = composeForTest({
    dir,
    tokenPath,
    workspaces: { workspacesRoot: path.join(dir, "ws") },
    ...(mirrorInbound ? { mirrorInbound } : {}),
  });
  const port = await graph.server.start();
  const call = async (body: unknown, token = fs.readFileSync(tokenPath, "utf8").trim()) => {
    const r = await fetch(`http://127.0.0.1:${port}/native/mirror/inbound`, {
      method: "POST",
      headers: { "x-squeak-token": token, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: r.status, json: (await r.json().catch(() => ({}))) as Record<string, unknown> };
  };
  return { call, stop: async () => (await graph.server.stop(), await graph.host.stop()) };
}

describe("POST /native/mirror/inbound", () => {
  it("is 404 when no Pond is mirrored", async () => {
    const s = await serve();
    try {
      expect((await s.call({ kind: "room" })).status).toBe(404);
    } finally {
      await s.stop();
    }
  });

  it("passes the body to the mirror and answers with its result, and needs the token", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const s = await serve((b) => (seen.push(b), { ok: true, duplicate: false }));
    try {
      expect(await s.call({ kind: "room", text: "hi" })).toMatchObject({ status: 200, json: { ok: true } });
      expect(seen).toEqual([{ kind: "room", text: "hi" }]);
      expect((await s.call({ kind: "room" }, "wrong")).status).toBeGreaterThanOrEqual(401);
    } finally {
      await s.stop();
    }
  });
});
