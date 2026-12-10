import { execFile } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";

import { HookIngressServer } from "./hook-ingress.js";
import { defaultNotifySettings, NotifySettingsStore } from "./notify-settings.js";
import { renderHookScript } from "./hook-install.js";
import type { HookEvent } from "./types.js";

const execFileAsync = promisify(execFile);

const servers: HookIngressServer[] = [];
const dirs: string[] = [];

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

function makeDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-ingress-"));
  dirs.push(dir);
  return dir;
}

interface Harness {
  port: number;
  tokenPath: string;
  token: string;
  events: HookEvent[];
}

async function startServer(): Promise<Harness> {
  const dir = makeDir();
  const tokenPath = path.join(dir, "hook-token");
  const port = await freePort();
  const events: HookEvent[] = [];

  const server = new HookIngressServer({ port, tokenPath, onEvent: (event) => events.push(event) });
  await server.start();
  servers.push(server);

  return { port, tokenPath, token: fs.readFileSync(tokenPath, "utf8").trim(), events };
}

/**
 * The handler acknowledges before dispatching, and the installed hook script
 * backgrounds its curl, so delivery is asynchronous by design. Wait for the
 * outcome rather than for a fixed number of milliseconds — a fixed sleep
 * passes on an idle machine and fails on a busy one.
 */
async function waitFor(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** For the cases that assert nothing arrived, where there is no edge to wait on. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 150));
}

afterEach(async () => {
  while (servers.length > 0) {
    await servers.pop()?.stop();
  }
  while (dirs.length > 0) {
    fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
  }
});

describe("HookIngressServer", () => {
  it("accepts an authorised hook post and normalizes it", async () => {
    const harness = await startServer();

    const response = await fetch(`http://127.0.0.1:${harness.port}/hook`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-squeak-token": harness.token,
        "x-squeak-agent": "claude",
      },
      body: JSON.stringify({
        hook_event_name: "Notification",
        session_id: "abc",
        message: "Claude needs your permission to use Bash",
      }),
    });
    await waitFor(() => harness.events.length > 0);

    expect(response.status).toBe(200);
    expect(harness.events).toHaveLength(1);
    expect(harness.events[0]?.event).toBe("Notification");
    expect(harness.events[0]?.sessionId).toBe("abc");
  });

  it("rejects a post without the shared token", async () => {
    const harness = await startServer();

    const response = await fetch(`http://127.0.0.1:${harness.port}/hook`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-squeak-agent": "claude" },
      body: "{}",
    });
    await settle();

    expect(response.status).toBe(403);
    expect(harness.events).toHaveLength(0);
  });

  it("rejects a token that is merely close", async () => {
    const harness = await startServer();

    const response = await fetch(`http://127.0.0.1:${harness.port}/hook`, {
      method: "POST",
      headers: {
        "x-squeak-token": `${harness.token.slice(0, -1)}x`,
        "x-squeak-agent": "claude",
      },
      body: "{}",
    });

    expect(response.status).toBe(403);
  });
});

describe("the installed hook script", () => {
  it("delivers a real agent payload end to end", async () => {
    const harness = await startServer();
    const dir = makeDir();
    const scriptPath = path.join(dir, "fleet-notify.sh");
    fs.writeFileSync(
      scriptPath,
      renderHookScript({ agent: "claude", port: harness.port, tokenPath: harness.tokenPath }),
      { mode: 0o755 },
    );

    await execFileAsync("/bin/sh", [
      "-c",
      `printf '%s' '${JSON.stringify({ hook_event_name: "Stop", session_id: "xyz" })}' | ${scriptPath}`,
    ]);
    await waitFor(() => harness.events.length > 0);

    expect(harness.events).toHaveLength(1);
    expect(harness.events[0]?.event).toBe("Stop");
    expect(harness.events[0]?.sessionId).toBe("xyz");
    expect(harness.events[0]?.agent).toBe("claude");
  });
});

describe("local state endpoint", () => {
  it("serves the current fleet state to a local UI without a token", async () => {
    const dir = makeDir();
    const port = await freePort();
    const server = new HookIngressServer({
      port,
      tokenPath: path.join(dir, "hook-token"),
      onEvent: () => undefined,
      readState: () => ({ active: [{ key: "a", state: "working" }], trackedCount: 26 }),
    });
    await server.start();
    servers.push(server);

    const response = await fetch(`http://127.0.0.1:${port}/state`);
    const body = (await response.json()) as { active: { key: string }[]; trackedCount: number };

    expect(response.status).toBe(200);
    // No CORS: any web page can reach 127.0.0.1, so a browser must not be able to read /state.
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
    expect(body.trackedCount).toBe(26);
    expect(body.active[0]?.key).toBe("a");
  });

  describe("change detection", () => {
    const start = async (readState: () => unknown, extra: { stateTtlMs?: number; stateWaitMs?: number } = {}) => {
      const dir = makeDir();
      const port = await freePort();
      const server = new HookIngressServer({
        port,
        tokenPath: path.join(dir, "hook-token"),
        onEvent: () => undefined,
        readState,
        ...extra,
      });
      await server.start();
      servers.push(server);
      return `http://127.0.0.1:${port}/state`;
    };

    it("answers 304 to a matching If-None-Match and 200 once the state differs", async () => {
      let n = 0;
      const url = await start(() => ({ n }), { stateTtlMs: 0 });
      const first = await fetch(url);
      const etag = first.headers.get("etag");
      expect(etag).toBeTruthy();
      expect(((await first.json()) as { n: number }).n).toBe(0);
      const same = await fetch(url, { headers: { "if-none-match": etag! } });
      expect(same.status).toBe(304);
      n = 1;
      const changed = await fetch(url, { headers: { "if-none-match": etag! } });
      expect(changed.status).toBe(200);
      expect(changed.headers.get("etag")).not.toBe(etag);
    });

    it("holds ?wait=<etag> until the state changes", async () => {
      let n = 0;
      const url = await start(() => ({ n }), { stateTtlMs: 50, stateWaitMs: 5000 });
      const etag = (await fetch(url)).headers.get("etag")!.replace(/"/g, "");
      const startedAt = Date.now();
      setTimeout(() => (n = 1), 300);
      const res = await fetch(`${url}?wait=${etag}`);
      expect(res.status).toBe(200);
      expect(((await res.json()) as { n: number }).n).toBe(1);
      expect(Date.now() - startedAt).toBeGreaterThanOrEqual(250);
      expect(Date.now() - startedAt).toBeLessThan(2500);
    });

    it("answers 304 when a held wait times out unchanged", async () => {
      const url = await start(() => ({ n: 0 }), { stateTtlMs: 50, stateWaitMs: 300 });
      const etag = (await fetch(url)).headers.get("etag")!.replace(/"/g, "");
      const res = await fetch(`${url}?wait=${etag}`);
      expect(res.status).toBe(304);
    });
  });

  it("says so rather than crashing when no state source is wired", async () => {
    const dir = makeDir();
    const port = await freePort();
    const server = new HookIngressServer({
      port,
      tokenPath: path.join(dir, "hook-token"),
      onEvent: () => undefined,
    });
    await server.start();
    servers.push(server);

    expect((await fetch(`http://127.0.0.1:${port}/state`)).status).toBe(503);
  });
});

describe("HookIngressServer control routes", () => {
  async function withControl() {
    const harness = await startServer();
    const server = servers.at(-1)!;
    const replies: Array<{ id: string; text: string; mode?: string; answersTurn?: string | null }> = [];
    const powerChoices: unknown[] = [];
    server.setControl({
      sessionMessage: (id) => ({ id, text: "A) yes\nB) no" }),
      transcript: (id, limit, before) => ({
        messages: [{ id: "m1", role: "user", text: id, at: null, turnId: String(limit) }],
        complete: true,
        ...(before ? { nextBefore: `got-${before}` } : {}),
      }),
      activity: (key) => ({ key, steps: [{ kind: "tool", text: "Run tests", at: null }], total: 1 }),
      changes: async (key) =>
        key === "claude-transcript:t1"
          ? { base: "origin/main", files: [], totals: { added: 0, removed: 0, files: 0 } }
          : null,
      changeFile: async (key, path) => (path === "a.ts" ? { path, patch: "@@ -1 +1 @@", truncated: false } : null),
      subagentActivity: (key, taskId) =>
        taskId === "toolu_known0001" ? { taskId, key, status: "running", steps: [], total: 0 } : null,
      reply: async (id, text, mode, answersTurn) => {
        replies.push({ id, text, ...(mode ? { mode } : {}), ...(answersTurn ? { answersTurn } : {}) });
        return { status: "started", via: "conductor" };
      },
      power: async (choice) => {
        powerChoices.push(choice);
        return choice === "auto" || choice === "low" || choice === "high"
          ? { ok: true }
          : { ok: false, reason: "That energy mode isn't available." };
      },
    });
    const base = `http://127.0.0.1:${harness.port}/control/session/abc-123`;
    const auth = { "x-squeak-token": harness.token };
    return { harness, base, auth, replies, powerChoices };
  }

  it("serves an add-on's routes behind the token, with :params, and answers 405 for another method", async () => {
    const harness = await startServer();
    const server = servers.at(-1)!;
    const picked: string[] = [];
    const view = () => ({ linked: true, workspaces: [{ id: "w1", picked: picked.includes("w1") }] });
    server.setControl({
      addonRoutes: [
        { method: "GET", path: "/control/host/workspaces", handle: () => ({ status: 200, body: view() }) },
        {
          method: "POST",
          path: "/control/host/workspaces",
          handle: (body: Record<string, unknown>) => {
            if (typeof body.id !== "string" || typeof body.picked !== "boolean") {
              return { status: 400, body: { error: "bad" } };
            }
            if (body.picked) picked.push(body.id);
            return { status: 200, body: view() };
          },
        },
        {
          method: "GET",
          path: "/control/host/:id/notes",
          handle: (_body: Record<string, unknown>, params: Record<string, string>) => ({
            status: 200,
            body: { id: params.id },
          }),
        },
      ],
    } as never);
    const url = `http://127.0.0.1:${harness.port}/control/host/workspaces`;
    const auth = { "x-squeak-token": harness.token };
    expect((await fetch(url)).status).toBe(403);
    expect(await (await fetch(url, { headers: auth })).json()).toEqual(view());
    const posted = await fetch(url, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ id: "w1", picked: true }),
    });
    expect(await posted.json()).toEqual({ linked: true, workspaces: [{ id: "w1", picked: true }] });
    expect((await fetch(url, { method: "POST", headers: auth, body: "{}" })).status).toBe(400);
    expect(posted.headers.get("access-control-allow-origin")).toBeNull();
    expect(
      await (await fetch(`http://127.0.0.1:${harness.port}/control/host/abc-1/notes`, { headers: auth })).json(),
    ).toEqual({
      id: "abc-1",
    });
    expect(
      (
        await fetch(`http://127.0.0.1:${harness.port}/control/host/abc-1/notes`, {
          method: "POST",
          headers: auth,
          body: "{}",
        })
      ).status,
    ).toBe(405);
  });

  it("accepts a terminal agent's fleet key as the target, as /state hands it out", async () => {
    const { harness, auth, replies } = await withControl();
    const base = `http://127.0.0.1:${harness.port}/control/session/claude-transcript:8ed8b2c9-29d6-443e-ab31-85495508d53d`;
    const response = await fetch(`${base}/reply`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ text: "B" }),
    });
    expect(response.status).toBe(200);
    expect(replies).toEqual([{ id: "claude-transcript:8ed8b2c9-29d6-443e-ab31-85495508d53d", text: "B" }]);
    // Still nothing that could climb out of the route.
    expect(
      (await fetch(`http://127.0.0.1:${harness.port}/control/session/a%2F..%2Fb/message`, { headers: auth })).status,
    ).toBe(404);
  });

  it("serves a session's activity only with the token, and never to a web page", async () => {
    const { harness, auth } = await withControl();
    const url = `http://127.0.0.1:${harness.port}/control/session/claude-transcript:t1/activity`;
    expect((await fetch(url)).status).toBe(403);
    const response = await fetch(url, { headers: auth });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      key: "claude-transcript:t1",
      steps: [{ kind: "tool", text: "Run tests", at: null }],
      total: 1,
    });
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("serves a session's changes and one listed file's diff only with the token, no CORS", async () => {
    const { harness, auth } = await withControl();
    const base = `http://127.0.0.1:${harness.port}/control/session/claude-transcript:t1/changes`;
    expect((await fetch(base)).status).toBe(403);
    const list = await fetch(base, { headers: auth });
    expect(list.status).toBe(200);
    expect((await list.json()).base).toBe("origin/main");
    expect(list.headers.get("access-control-allow-origin")).toBeNull();
    expect((await fetch(`${base}/file?path=a.ts`)).status).toBe(403);
    const file = await fetch(`${base}/file?path=a.ts`, { headers: auth });
    expect((await file.json()).patch).toBe("@@ -1 +1 @@");
    expect((await fetch(`${base}/file?path=../x`, { headers: auth })).status).toBe(404);
    expect((await fetch(`${base}/file`, { headers: auth })).status).toBe(404);
    expect((await fetch(base.replace("t1", "nope"), { headers: auth })).status).toBe(404);
  });

  it("lists and changes a chat queue only with the token, checks the id is still queued, and sends no CORS header", async () => {
    const harness = await startServer();
    const server = servers.at(-1)!;
    const actions: string[] = [];
    server.setControl({
      sessionMessage: () => ({}),
      reply: async () => ({}),
      queue: async (id) => (id === "gone" ? null : [{ id: "m_1", text: "x".repeat(5000), mode: "queue", position: 1 }]),
      queueAction: async (id, messageId, action) => {
        // The relay re-reads the queue itself and refuses an id that is not pending.
        if (messageId !== "m_1") return { ok: false, reason: "That message already went to the agent." };
        actions.push(`${id}/${messageId}/${action}`);
        return { ok: true };
      },
    });
    const base = `http://127.0.0.1:${harness.port}/control/session/abc-123/queue`;
    const auth = { "x-squeak-token": harness.token };
    expect((await fetch(base)).status).toBe(403);
    expect((await fetch(`${base}/m_1/promote`, { method: "POST" })).status).toBe(403);
    const list = await fetch(base, { headers: auth });
    expect(list.status).toBe(200);
    expect(list.headers.get("access-control-allow-origin")).toBeNull();
    const body = (await list.json()) as { items: Array<{ id: string; text: string }> };
    expect(body.items[0]!.id).toBe("m_1");
    expect(body.items[0]!.text).toHaveLength(4000);
    expect((await fetch(`http://127.0.0.1:${harness.port}/control/session/gone/queue`, { headers: auth })).status).toBe(
      404,
    );
    expect((await fetch(`${base}/m_1/promote`, { method: "POST", headers: auth })).status).toBe(200);
    expect((await fetch(`${base}/m_1/cancel`, { method: "POST", headers: auth })).status).toBe(200);
    expect((await fetch(`${base}/m_9/promote`, { method: "POST", headers: auth })).status).toBe(404);
    expect((await fetch(`${base}/bad%2Fid/promote`, { method: "POST", headers: auth })).status).toBe(404);
    expect((await fetch(`${base}/m_1/promote`, { headers: auth })).status).toBe(405);
    expect(actions).toEqual(["abc-123/m_1/promote", "abc-123/m_1/cancel"]);
  });

  it("corrects a session's project only with the token, POST only, strict body, no CORS header", async () => {
    const harness = await startServer();
    const server = servers.at(-1)!;
    const seen: Array<[string, unknown]> = [];
    server.setControl({
      sessionMessage: () => ({}),
      reply: async () => ({}),
      projectCorrection: (key, request) => {
        seen.push([key, request]);
        const id = (request as { projectId?: unknown }).projectId;
        return id === null || id === "known" ? { ok: true } : { ok: false, reason: "That project isn't known." };
      },
    });
    const url = `http://127.0.0.1:${harness.port}/control/session/claude-transcript:abc/project`;
    const auth = { "x-squeak-token": harness.token };
    expect((await fetch(url, { method: "POST", body: "{}" })).status).toBe(403);
    expect((await fetch(url, { headers: auth })).status).toBe(405);
    const ok = await fetch(url, { method: "POST", headers: auth, body: JSON.stringify({ projectId: "known" }) });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("access-control-allow-origin")).toBeNull();
    expect(
      (await fetch(url, { method: "POST", headers: auth, body: JSON.stringify({ projectId: null }) })).status,
    ).toBe(200);
    const bad = await fetch(url, { method: "POST", headers: auth, body: JSON.stringify({ projectId: "x" }) });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "That project isn't known." });
    expect((await fetch(url, { method: "POST", headers: auth, body: "not json" })).status).toBe(400);
    expect(seen[0]).toEqual(["claude-transcript:abc", { projectId: "known" }]);
  });

  it("serves a transcript only with the token, clamps the limit, and sends no CORS header", async () => {
    const { base, auth } = await withControl();
    expect((await fetch(`${base}/transcript`)).status).toBe(403);
    const limitOf = async (query: string): Promise<string | null> => {
      const response = await fetch(`${base}/transcript${query}`, { headers: auth });
      expect(response.status).toBe(200);
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
      const body = (await response.json()) as { messages: Array<{ turnId: string | null }>; complete: boolean };
      return body.messages[0]?.turnId ?? null;
    };
    const first = await fetch(`${base}/transcript`, { headers: auth });
    expect(await first.json()).toEqual({
      messages: [{ id: "m1", role: "user", text: "abc-123", at: null, turnId: "40" }],
      complete: true,
    });
    expect(await limitOf("?limit=5")).toBe("5");
    expect(await limitOf("?limit=9999")).toBe("200");
    expect(await limitOf("?limit=0")).toBe("40");
    expect(await limitOf("?limit=-3")).toBe("40");
    expect(await limitOf("?limit=abc")).toBe("40");
    const paged = await fetch(`${base}/transcript?limit=5&before=123`, { headers: auth });
    expect(((await paged.json()) as { nextBefore: string }).nextBefore).toBe("got-123");
    for (const bad of ["abc", "-1", "0", "1.5", "12%20", "1e3"]) {
      expect((await fetch(`${base}/transcript?before=${bad}`, { headers: auth })).status).toBe(400);
    }
    expect((await fetch(`${base}/transcripts`, { headers: auth })).status).toBe(404);
    expect((await fetch(`${base}/transcript`, { method: "POST", headers: auth })).status).toBe(405);
  });

  it("refuses control requests without the token", async () => {
    const { base, replies } = await withControl();
    expect((await fetch(`${base}/message`)).status).toBe(403);
    const reply = await fetch(`${base}/reply`, { method: "POST", body: JSON.stringify({ text: "A" }) });
    expect(reply.status).toBe(403);
    expect(replies).toEqual([]);
  });

  it("passes a reply through and returns its outcome", async () => {
    const { base, auth, replies } = await withControl();
    const response = await fetch(`${base}/reply`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ text: "B" }),
    });
    expect(await response.json()).toEqual({ status: "started", via: "conductor" });
    expect(replies).toEqual([{ id: "abc-123", text: "B" }]);
  });

  it("passes a steer or queue mode through, and refuses any other", async () => {
    const { base, auth, replies } = await withControl();
    for (const mode of ["steer", "queue"]) {
      const response = await fetch(`${base}/reply`, {
        method: "POST",
        headers: auth,
        body: JSON.stringify({ text: "go", mode }),
      });
      expect(response.status).toBe(200);
    }
    const bad = await fetch(`${base}/reply`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ text: "go", mode: "interrupt" }),
    });
    expect(bad.status).toBe(400);
    expect(replies).toEqual([
      { id: "abc-123", text: "go", mode: "steer" },
      { id: "abc-123", text: "go", mode: "queue" },
    ]);
  });

  it("changes the awake session only for a caller with the token, and says why not", async () => {
    const harness = await startServer();
    const server = servers.at(-1)!;
    const requests: unknown[] = [];
    const state = { startedAt: "2026-10-19T10:00:00.000Z", until: "2026-10-19T11:00:00.000Z" };
    server.setControl({
      sessionMessage: () => null,
      reply: async () => null,
      awake: (request) => {
        requests.push(request);
        return (request as { action?: string }).action === "start"
          ? { ok: true, state }
          : { ok: false, reason: "No awake session is running to add time to." };
      },
    });
    const url = `http://127.0.0.1:${harness.port}/control/keep-awake`;
    const auth = { "x-squeak-token": harness.token };
    const start = JSON.stringify({ action: "start", minutes: 60 });
    expect((await fetch(url, { method: "POST", body: start })).status).toBe(403);
    expect((await fetch(url, { method: "POST", headers: auth, body: "{nope" })).status).toBe(400);
    expect(requests).toEqual([]);
    const ok = await fetch(url, { method: "POST", headers: auth, body: start });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("access-control-allow-origin")).toBeNull();
    expect(await ok.json()).toEqual({ keepAwake: true, awake: state });
    const refused = await fetch(url, { method: "POST", headers: auth, body: JSON.stringify({ action: "extend" }) });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: "No awake session is running to add time to." });
  });

  it("serves an add-on's control routes only with the token, 404 without them, 405/400, its own status codes", async () => {
    const harness = await startServer();
    const server = servers.at(-1)!;
    const base = `http://127.0.0.1:${harness.port}/control/relay`;
    const auth = { "x-squeak-token": harness.token };
    const status = { state: "off", port: 8788 };
    server.setControl({ sessionMessage: () => null, reply: async () => null });
    expect((await fetch(base, { headers: auth })).status).toBe(404);
    const calls: unknown[] = [];
    server.setControl({
      sessionMessage: () => null,
      reply: async () => null,
      addonRoutes: [
        { method: "GET", path: "/control/relay", handle: () => ({ status: 200, body: status }) },
        {
          method: "POST",
          path: "/control/relay/setup",
          handle: (body) => {
            calls.push(body);
            return body.force === true
              ? { status: 200, body: { ok: true, status } }
              : { status: 409, body: { ok: false, reason: "no", status } };
          },
        },
        { method: "POST", path: "/control/relay/reset", handle: () => ({ status: 200, body: { ok: true, status } }) },
      ],
    });
    expect((await fetch(base)).status).toBe(403);
    expect((await fetch(`${base}/setup`, { method: "POST" })).status).toBe(403);
    expect((await fetch(`${base}/reset`, { method: "POST" })).status).toBe(403);
    expect((await fetch(`${base}/setup`, { headers: auth })).status).toBe(405);
    expect((await fetch(`${base}/setup`, { method: "POST", headers: auth, body: "{nope" })).status).toBe(400);
    expect(calls).toEqual([]);
    const got = await fetch(base, { headers: auth });
    expect(got.status).toBe(200);
    expect(got.headers.get("access-control-allow-origin")).toBeNull();
    expect(await got.json()).toEqual(status);
    const refused = await fetch(`${base}/setup`, { method: "POST", headers: auth, body: "{}" });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ ok: false, reason: "no", status });
    const forced = await fetch(`${base}/setup`, { method: "POST", headers: auth, body: '{"force":true}' });
    expect(await forced.json()).toEqual({ ok: true, status });
    expect((await fetch(`${base}/reset`, { method: "POST", headers: auth })).status).toBe(200);
  });

  it("serves the hooks routes only with the token, 503 unwired, 405/400, 409 on refusal, no CORS", async () => {
    const harness = await startServer();
    const server = servers.at(-1)!;
    const base = `http://127.0.0.1:${harness.port}/control/hooks`;
    const auth = { "x-squeak-token": harness.token };
    const status = { state: "missing" };
    server.setControl({ sessionMessage: () => null, reply: async () => null });
    expect((await fetch(base, { headers: auth })).status).toBe(503);
    let installs = 0;
    server.setControl({
      sessionMessage: () => null,
      reply: async () => null,
      hooks: {
        status: () => status,
        install: async () => {
          installs += 1;
          return { ok: true, status };
        },
        uninstall: async () => ({ ok: false, reason: "no", status }),
      },
    });
    expect((await fetch(base)).status).toBe(403);
    expect((await fetch(`${base}/install`, { method: "POST" })).status).toBe(403);
    expect((await fetch(`${base}/install`, { headers: auth })).status).toBe(405);
    expect((await fetch(base, { method: "POST", headers: auth })).status).toBe(405);
    expect((await fetch(`${base}/install`, { method: "POST", headers: auth, body: "{nope" })).status).toBe(400);
    expect(installs).toBe(0);
    const got = await fetch(base, { headers: auth });
    expect(got.headers.get("access-control-allow-origin")).toBeNull();
    expect(await got.json()).toEqual(status);
    const ok = await fetch(`${base}/install`, { method: "POST", headers: auth, body: "{}" });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, status });
    const refused = await fetch(`${base}/uninstall`, { method: "POST", headers: auth });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ ok: false, reason: "no", status });
  });

  it("reads and changes notification settings only with the token, strictly", async () => {
    const harness = await startServer();
    const server = servers.at(-1)!;
    const store = new NotifySettingsStore(path.join(makeDir(), "notify-settings.json"));
    const view = () => ({ ...store.snapshot(), channels: { telegram: true, cliq: false } });
    const url = `http://127.0.0.1:${harness.port}/control/notify`;
    const auth = { "x-squeak-token": harness.token };
    server.setControl({ sessionMessage: () => null, reply: async () => null });
    expect((await fetch(url, { headers: auth })).status).toBe(503);
    server.setControl({
      sessionMessage: () => null,
      reply: async () => null,
      notify: {
        read: view,
        apply: (request) => {
          const outcome = store.apply(request);
          return outcome.ok ? { ok: true, state: view() } : outcome;
        },
      },
    });
    expect((await fetch(url)).status).toBe(403);
    expect((await fetch(url, { method: "POST", body: "{}" })).status).toBe(403);
    expect((await fetch(url, { method: "DELETE", headers: auth })).status).toBe(405);
    const read = await fetch(url, { headers: auth });
    expect(read.status).toBe(200);
    expect(read.headers.get("access-control-allow-origin")).toBeNull();
    expect(await read.json()).toEqual({ ...defaultNotifySettings(), channels: { telegram: true, cliq: false } });
    expect((await fetch(url, { method: "POST", headers: auth, body: "{nope" })).status).toBe(400);
    const post = (body: unknown) => fetch(url, { method: "POST", headers: auth, body: JSON.stringify(body) });
    for (const bad of [
      { channel: "telegram", change: { error: true } },
      { channel: "telegram", change: { muted: "yes" } },
      { channel: "telegram", change: { muted: true, stalled: false } },
      { channel: "phone", change: { muted: true } },
      { channel: "telegram", change: { muted: true }, extra: 1 },
      { channel: "cliq", change: { quiet: { from: "25:00", to: "07:00" } } },
    ]) {
      const refused = await post(bad);
      expect(refused.status).toBe(400);
      expect(await refused.json()).toEqual({ error: "Not a notification setting this Mac understands." });
    }
    expect(store.settings).toEqual(defaultNotifySettings());
    const ok = await post({ channel: "cliq", change: { finished: "off" } });
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { cliq: { finished: string }; telegram: { finished: string } };
    expect(body.cliq.finished).toBe("off");
    expect(body.telegram.finished).toBe("replyable");
  });

  it("passes the turn a reply answers through, and rejects one that is not a string", async () => {
    const { base, auth, replies } = await withControl();
    const ok = await fetch(`${base}/reply`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ text: "B", answersTurn: "turn-7" }),
    });
    expect(ok.status).toBe(200);
    expect(replies).toEqual([{ id: "abc-123", text: "B", answersTurn: "turn-7" }]);
    const bad = await fetch(`${base}/reply`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ text: "B", answersTurn: 7 }),
    });
    expect(bad.status).toBe(400);
    expect(replies).toHaveLength(1);
  });
});

describe("HookIngressServer remote routes", () => {
  it("routes device actions to the remote handler, token-gated, with the right methods", async () => {
    const harness = await startServer();
    const server = servers.at(-1)!;
    const calls: Array<[string, string | null]> = [];
    server.setControl({
      sessionMessage: () => null,
      reply: async () => null,
      remote: async (action, id) => {
        calls.push([action, id]);
        return { action, id };
      },
    });
    const base = `http://127.0.0.1:${harness.port}/control/remote`;
    const auth = { "x-squeak-token": harness.token };

    expect((await fetch(`${base}/status`)).status).toBe(403);
    expect(await (await fetch(`${base}/status`, { headers: auth })).json()).toEqual({ action: "status", id: null });
    expect((await fetch(`${base}/approve/phone-1`, { headers: auth })).status).toBe(405);
    await fetch(`${base}/approve/phone-1`, { method: "POST", headers: auth });
    expect(calls).toEqual([
      ["status", null],
      ["approve", "phone-1"],
    ]);
  });
});

describe("HookIngressServer remote account link", () => {
  it("takes a ticket by POST only, with the token, and passes the parsed body", async () => {
    const harness = await startServer();
    const server = servers.at(-1)!;
    const calls: Array<[string, unknown]> = [];
    server.setControl({
      sessionMessage: () => null,
      reply: async () => null,
      remote: async (action, _id, body) => {
        calls.push([action, body]);
        return { ok: true, email: "o@example.com" };
      },
    });
    const url = `http://127.0.0.1:${harness.port}/control/remote/account/link`;
    const auth = { "x-squeak-token": harness.token };
    expect((await fetch(url, { method: "POST", body: "{}" })).status).toBe(403);
    expect((await fetch(url, { headers: auth })).status).toBe(405);
    const ok = await fetch(url, { method: "POST", headers: auth, body: JSON.stringify({ ticket: "T" }) });
    expect(ok.headers.get("access-control-allow-origin")).toBeNull();
    expect(await ok.json()).toEqual({ ok: true, email: "o@example.com" });
    expect(calls).toEqual([["account-link", { ticket: "T" }]]);
    const both = await fetch(url, { method: "POST", headers: auth, body: JSON.stringify({ ticket: "T", token: "K" }) });
    expect(await both.json()).toEqual({ ok: true, email: "o@example.com" });
    expect(calls.at(-1)).toEqual(["account-link", { ticket: "T", token: "K" }]);
    calls.pop();
    const bad = await fetch(url, { method: "POST", headers: auth, body: "nope" });
    expect(await bad.json()).toMatchObject({ ok: false });
    expect(
      (await fetch(url, { method: "POST", headers: auth, body: "x".repeat(5000) }).catch(() => ({ status: 413 })))
        .status,
    ).toBe(413);
    expect(calls).toHaveLength(1);
  });
});

describe("HookIngressServer answer routes", () => {
  async function withAnswer() {
    const harness = await startServer();
    const server = servers.at(-1)!;
    const answered: Array<{ id: string; body: unknown }> = [];
    server.setControl({
      sessionMessage: () => ({}),
      reply: async () => ({}),
      question: (id) => (id === "abc" ? { toolUseId: "t1", kind: "question", questions: [], plan: null } : null),
      answer: async (id, body) => {
        answered.push({ id, body });
        return { status: "answered", via: "conductor" };
      },
    });
    const base = `http://127.0.0.1:${harness.port}/control/session/abc`;
    return { base, auth: { "x-squeak-token": harness.token }, answered };
  }

  it("serves the pending question and takes an answer, only with the token and never to a web page", async () => {
    const { base, auth, answered } = await withAnswer();
    expect((await fetch(`${base}/question`)).status).toBe(403);
    const read = await fetch(`${base}/question`, { headers: auth });
    expect(read.headers.get("access-control-allow-origin")).toBeNull();
    expect(await read.json()).toMatchObject({ toolUseId: "t1" });
    expect(
      await (
        await fetch(`http://127.0.0.1:${new URL(base).port}/control/session/zzz/question`, { headers: auth })
      ).json(),
    ).toBeNull();

    expect((await fetch(`${base}/answer`, { method: "POST", body: "{}" })).status).toBe(403);
    const body = { toolUseId: "t1", plan: { approve: true } };
    const response = await fetch(`${base}/answer`, { method: "POST", headers: auth, body: JSON.stringify(body) });
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
    expect(await response.json()).toEqual({ status: "answered", via: "conductor" });
    expect(answered).toEqual([{ id: "abc", body }]);
    expect((await fetch(`${base}/answer`, { method: "POST", headers: auth, body: "{nope" })).status).toBe(400);
    expect((await fetch(`${base}/answer`, { headers: auth })).status).toBe(405);
  });
});

describe("HookIngressServer GET /control/flags", () => {
  it("lists flags behind the token, read-only, with no CORS header", async () => {
    const harness = await startServer();
    const server = servers.at(-1)!;
    server.setControl({
      sessionMessage: () => ({}),
      reply: async () => ({ status: "started", via: "conductor" }),
      flags: () => [{ name: "remote.local", value: true, source: "default" }],
    });
    const url = `http://127.0.0.1:${harness.port}/control/flags`;
    const ok = await fetch(url, { headers: { "x-squeak-token": harness.token } });
    expect(await ok.json()).toEqual({ flags: [{ name: "remote.local", value: true, source: "default" }] });
    expect(ok.headers.get("access-control-allow-origin")).toBeNull();
    expect((await fetch(url)).status).toBe(403);
    expect((await fetch(url, { method: "POST", headers: { "x-squeak-token": harness.token } })).status).toBe(405);
  });
});

describe("HookIngressServer gateway pairing routes", () => {
  it("gates, shapes and answers /control/voice/gateway*", async () => {
    const harness = await startServer();
    const server = servers.at(-1)!;
    const approvals: boolean[] = [];
    const base = `http://127.0.0.1:${harness.port}/control/voice/gateway`;
    const auth = { "x-squeak-token": harness.token };
    server.setControl({ sessionMessage: () => null, reply: async () => null });
    expect((await fetch(base, { headers: auth })).status).toBe(503);
    server.setControl({
      sessionMessage: () => null,
      reply: async () => null,
      voiceGateway: {
        read: () => ({ pairing: null, status: { state: "none" } }),
        pair: () => ({ ok: true, code: "SQ1-abc", expiresAt: 42 }),
        approve: async (approve) => {
          approvals.push(approve);
          return approve ? { ok: true } : { ok: false, reason: "No gateway has asked to pair yet." };
        },
      },
    });
    for (const url of [base, `${base}/pair`, `${base}/approve`]) {
      expect((await fetch(url, url === base ? { method: "GET" } : { method: "POST", body: "{}" })).status).toBe(403);
    }
    expect((await fetch(`${base}/pair`, { headers: auth })).status).toBe(405);
    expect((await fetch(base, { method: "POST", headers: auth, body: "{}" })).status).toBe(405);
    const read = await fetch(base, { headers: auth });
    expect(read.status).toBe(200);
    expect(read.headers.get("access-control-allow-origin")).toBeNull();
    expect(await read.json()).toEqual({ pairing: null, status: { state: "none" } });
    const pair = await fetch(`${base}/pair`, { method: "POST", headers: auth, body: "{}" });
    expect(pair.headers.get("access-control-allow-origin")).toBeNull();
    expect(await pair.json()).toEqual({ ok: true, code: "SQ1-abc", expiresAt: 42 });
    expect((await fetch(`${base}/pair`, { method: "POST", headers: auth, body: "{nope" })).status).toBe(400);
    const approve = (body: unknown) =>
      fetch(`${base}/approve`, { method: "POST", headers: auth, body: JSON.stringify(body) });
    for (const bad of [{}, { approve: "yes" }, { approve: true, extra: 1 }]) {
      expect((await approve(bad)).status).toBe(400);
    }
    expect(approvals).toEqual([]);
    expect(await (await approve({ approve: true })).json()).toEqual({ ok: true });
    const declined = await approve({ approve: false });
    expect(declined.status).toBe(400);
    expect(await declined.json()).toEqual({ error: "No gateway has asked to pair yet." });
    expect(approvals).toEqual([true, false]);
    server.setControl({
      sessionMessage: () => null,
      reply: async () => null,
      voiceGateway: {
        read: () => null,
        pair: () => ({ ok: false, reason: "needs a database", unavailable: true }),
        approve: async () => ({ ok: true }),
      },
    });
    expect((await fetch(`${base}/pair`, { method: "POST", headers: auth, body: "{}" })).status).toBe(503);
  });
});

describe("HookIngressServer gateway claim route", () => {
  it("gates and shapes POST /control/voice/gateway/claim", async () => {
    const harness = await startServer();
    const server = servers.at(-1)!;
    const url = `http://127.0.0.1:${harness.port}/control/voice/gateway/claim`;
    const auth = { "x-squeak-token": harness.token };
    const post = (body: string, headers: Record<string, string> = auth) =>
      fetch(url, { method: "POST", headers, body });
    const seen: string[] = [];
    const base = {
      read: () => null,
      pair: () => ({ ok: false as const, reason: "x" }),
      approve: async () => ({ ok: true as const }),
    };
    server.setControl({ sessionMessage: () => null, reply: async () => null, voiceGateway: base });
    expect((await post(JSON.stringify({ code: "K7M2-QX9P" }))).status).toBe(404);
    server.setControl({
      sessionMessage: () => null,
      reply: async () => null,
      voiceGateway: {
        ...base,
        claim: async (code) => {
          seen.push(code);
          if (code === "NOPE") return { ok: false, status: 400, reason: "That code isn't showing on an add-on." };
          if (code === "SHARED") return { ok: false, status: 503, reason: "Phone calls need your own Firebase" };
          return { ok: true, name: "Squeak Voice", version: "0.9.0" };
        },
      },
    });
    expect((await post(JSON.stringify({ code: "K7M2-QX9P" }), {})).status).toBe(403);
    expect((await fetch(url, { headers: auth })).status).toBe(405);
    for (const bad of ["{nope", "{}", JSON.stringify({ code: 1 }), JSON.stringify({ code: "A", x: 1 })]) {
      expect((await post(bad)).status).toBe(400);
    }
    expect(seen).toEqual([]);
    const ok = await post(JSON.stringify({ code: "K7M2-QX9P" }));
    expect(ok.headers.get("access-control-allow-origin")).toBeNull();
    expect(await ok.json()).toEqual({ ok: true, name: "Squeak Voice", version: "0.9.0" });
    const bad = await post(JSON.stringify({ code: "NOPE" }));
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "That code isn't showing on an add-on." });
    expect((await post(JSON.stringify({ code: "SHARED" }))).status).toBe(503);
  });
});
