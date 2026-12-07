// The always-on stream's sidebar frames and "Mark as unread" (Mac Core lane gaps): `attention` for a Pond whose Room is not
// open, the `snapshot` frame equal to WorkState's read, and POST /native/attention/unread moving readUpTo back.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { composeForTest } from "../test-support/compose.js";

async function rig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "attention-global-"));
  const tokenPath = path.join(dir, "hook-token");
  const c = composeForTest({ dir, tokenPath, workspaces: { squeakRoot: path.join(dir, "ws") } });
  const port = await c.server.start();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "attention-global-pond-"));
  const project = c.store.createProject({ name: "Shop", rootPath: root, defaultBranch: "main", kind: "folder" });
  const token = fs.readFileSync(tokenPath, "utf8").trim();
  const ac = new AbortController();
  const say = (text = "hi") =>
    c.room.post({ projectId: project.id, author: { kind: "person", id: "u", name: "Asha" }, kind: "message", text });
  const open = async (auth = true) => {
    const res = await fetch(`http://127.0.0.1:${port}/native/repo-events/stream`, {
      headers: auth ? { "x-squeak-token": token } : {},
      signal: ac.signal,
    });
    const reader = res.body!.getReader();
    let text = "";
    const until = async (needle: string): Promise<string> => {
      while (!text.includes(needle)) {
        const next = await reader.read();
        if (next.done) throw new Error(`closed before ${needle}`);
        text += new TextDecoder().decode(next.value);
      }
      return text;
    };
    const frames = (event: string): Array<Record<string, unknown>> =>
      text
        .split("\n\n")
        .filter((f) => f.startsWith(`event: ${event}\n`))
        .map((f) => JSON.parse(f.split("\ndata: ")[1]!) as Record<string, unknown>);
    return { res, until, frames };
  };
  const post = (p: string, body: unknown, auth = true) =>
    fetch(`http://127.0.0.1:${port}${p}`, {
      method: "POST",
      headers: { ...(auth ? { "x-squeak-token": token } : {}), "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const stop = async () => {
    ac.abort();
    await c.server.stop();
    await c.host.stop();
  };
  return { ...c, project, say, open, post, stop };
}

describe("the always-on stream (GET /native/repo-events/stream)", () => {
  it("is token-gated and carries no CORS header", async () => {
    const s = await rig();
    try {
      expect((await s.open(false)).res.status).toBe(401);
      const ok = await s.open();
      expect(ok.res.status).toBe(200);
      expect(ok.res.headers.get("access-control-allow-origin")).toBeNull();
    } finally {
      await s.stop();
    }
  });

  it("changes a Pond's mark through an attention frame when a post lands in a Pond whose Room is not open", async () => {
    const s = await rig();
    try {
      const stream = await s.open();
      await stream.until("event: snapshot");
      s.say("one");
      await stream.until('"unread":1');
      expect(stream.frames("attention").at(-1)).toMatchObject({
        scope: `pond:${s.project.id}`,
        unread: 1,
        mark: "unread",
      });
    } finally {
      await s.stop();
    }
  });

  it("reports a Pond's work change without any screen or arrival having touched its scope", async () => {
    const s = await rig();
    try {
      const stream = await s.open();
      await stream.until("event: snapshot");
      s.workShell.work.apply({
        t: "task.made",
        pond: s.project.id,
        task: "t1",
        spec: { text: "x", title: "x" },
        at: 1,
      });
      // a Pond that never had a post or a screen still reports (here a Task made: the view is the same, so it is the first frame)
      await stream.until(`"scope":"pond:${s.project.id}"`);
      expect(stream.frames("attention").some((f) => f.scope === `pond:${s.project.id}`)).toBe(true);
    } finally {
      await s.stop();
    }
  });

  it("opens with a snapshot equal to what work.read gives, with the Pond's attention views", async () => {
    const s = await rig();
    try {
      s.workShell.work.apply({
        t: "task.made",
        pond: s.project.id,
        task: "t1",
        spec: { text: "x", title: "x" },
        at: 1,
      });
      const stream = await s.open();
      await stream.until("event: snapshot");
      const snap = stream.frames("snapshot")[0]! as {
        ponds: { id: string; work: unknown; attention: Record<string, unknown> }[];
      };
      const mine = snap.ponds.find((p) => p.id === s.project.id)!;
      expect(mine.work).toEqual(JSON.parse(JSON.stringify(s.workShell.work.read({ pond: s.project.id }))));
      expect((mine.work as { tasks: unknown[] }).tasks).toHaveLength(1);
      expect(mine.attention[`pond:${s.project.id}`]).toMatchObject({ unread: 0, mark: null });
    } finally {
      await s.stop();
    }
  });
});

describe("POST /native/attention/unread", () => {
  it("moves readUpTo back before the newest counted item and the stream says so", async () => {
    const s = await rig();
    try {
      const scope = `pond:${s.project.id}` as const;
      s.attention.read([scope]);
      const a = s.say("one");
      const b = s.say("two");
      s.attention.apply({ t: "screen", conn: "m", shown: [{ scope, through: b.seq, atBottom: true }] });
      s.attention.apply({ t: "closed", conn: "m" });
      expect(s.attention.read([scope])[scope]).toMatchObject({ readUpTo: b.seq, unread: 0, mark: null });
      const stream = await s.open();
      await stream.until("event: snapshot");

      expect((await s.post("/native/attention/unread", { scope }, false)).status).toBe(401);
      expect((await s.post("/native/attention/unread", { scope: "nope" })).status).toBe(400);
      expect((await s.post("/native/attention/unread", { scope, x: 1 })).status).toBe(400);
      const res = await s.post("/native/attention/unread", { scope });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { views: Record<string, Record<string, unknown>> };
      expect(body.views[scope]).toMatchObject({ readUpTo: b.seq - 1, unread: 1, mark: "unread" });
      expect(a.seq).toBeLessThan(b.seq);
      expect(s.store.roomMarker(s.project.id, "read")).toBe(b.seq - 1);
      await stream.until('"mark":"unread"');
      // already unread: no further move
      const again = (await (await s.post("/native/attention/unread", { scope })).json()) as typeof body;
      expect(again.views[scope]).toMatchObject({ readUpTo: b.seq - 1, unread: 1 });
    } finally {
      await s.stop();
    }
  });

  it("leaves a scope with nothing that counts as it was", async () => {
    const s = await rig();
    try {
      const scope = `pond:${s.project.id}` as const;
      const res = await s.post("/native/attention/unread", { scope });
      expect(((await res.json()) as { views: Record<string, unknown> }).views[scope]).toMatchObject({
        unread: 0,
        mark: null,
      });
    } finally {
      await s.stop();
    }
  });
});
