// L9 quick-send daemon inputs, over HTTP: the Pond's open Ducks and Members for "@", the Ponds a person can post in (newest
// first), and a Room post that carries a screen PNG and a file. Temp store, loopback ephemeral port, stub host.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { composeForTest } from "../../test-support/compose.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a test reads whatever shape the route sent
type Json = any;

const open: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const f of open.splice(0)) await f();
});

const PNG_1X1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

async function rig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quick-send-"));
  const tokenPath = path.join(dir, "hook-token");
  const { store, host, server } = composeForTest({
    dir,
    tokenPath,
    heartbeatMs: 40,
    workspaces: { workspacesRoot: path.join(dir, "ws") },
    room: { ownerName: () => "Sam", attachmentsDir: path.join(dir, "attachments") },
  });
  const port = await server.start();
  open.push(async () => {
    await server.stop();
    await host.stop();
  });
  const token = fs.readFileSync(tokenPath, "utf8").trim();
  const call = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${url}`, {
      method,
      headers: { "x-squeak-token": token, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as Json };
  };
  const pond = (name: string) =>
    store.createProject({ name, rootPath: path.join(dir, name), defaultBranch: "main", kind: "folder" });
  return { store, call, pond, port, token };
}

describe("quick-send daemon inputs", () => {
  it("lists a Pond's open Ducks with their colour seed", async () => {
    const r = await rig();
    const p = r.pond("app");
    const duck = r.store.createDuck({ projectId: p.id, name: "Pip" });
    const res = await r.call("GET", `/native/projects/${p.id}/mentionables`);
    expect(res.status).toBe(200);
    expect(res.body.ducks).toEqual([expect.objectContaining({ id: duck.id, name: "Pip", open: true })]);
    expect(typeof res.body.ducks[0].colourSeed).toBe("string");
    expect(res.body.members).toEqual([]);
  });

  it("an unknown Pond has no mentionables", async () => {
    const r = await rig();
    expect((await r.call("GET", "/native/projects/nope/mentionables")).status).toBe(404);
  });

  it("lists the Ponds to post in, most recently active first", async () => {
    const r = await rig();
    const a = r.pond("alpha");
    const b = r.pond("beta");
    const res = await r.call("GET", "/native/quick-send/ponds");
    expect(res.status).toBe(200);
    expect(res.body.ponds.map((p: { id: string }) => p.id).sort()).toEqual([a.id, b.id].sort());
    const times = res.body.ponds.map((p: { lastActiveAt: number }) => p.lastActiveAt);
    expect(times).toEqual([...times].sort((x: number, y: number) => y - x));
  });

  it("a Room post carries a screen PNG and a file, and answers with the post id", async () => {
    const r = await rig();
    const p = r.pond("app");
    const res = await r.call("POST", `/native/projects/${p.id}/room`, {
      text: "look at this",
      attachments: [
        { name: "screen.png", data: PNG_1X1 },
        { name: "notes.txt", data: Buffer.from("hello").toString("base64") },
      ],
    });
    expect(res.status).toBe(201);
    expect(typeof res.body.post.id).toBe("string");
    expect(res.body.post.attachments.map((a: { kind: string }) => a.kind).sort()).toEqual(["file", "image"]);
  });
});
