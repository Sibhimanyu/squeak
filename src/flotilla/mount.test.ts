import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { FakeRtdb } from "../remote/fake-rtdb.js";
import { RtdbRest } from "../remote/rtdb-rest.js";
import { type ChatStarter } from "../native/chat-starter.js";
import type { SessionHost } from "../native/host.js";
import type { NativeStore } from "../native/store.js";
import type { Runner, RunnerHooks } from "../native/types.js";
import { composeForTest } from "../test-support/compose.js";
import { FlotillaBridge } from "./bridge.js";
import { hostPortFor } from "./index.js";
import { FlotillaRoutes, type MountDeps } from "./mount.js";
import { FlotillaService } from "./service.js";
import { named } from "./named-account.test-fixture.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function boot(
  on: boolean,
  remote: string | null = "git@github.com:a/b.git",
  extra?: (h: { host: SessionHost; store: NativeStore; starter: ChatStarter }) => Partial<MountDeps>,
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flotilla-srv-"));
  const rtdb = new FakeRtdb();
  const dbUrl = await rtdb.start();
  const hooks: RunnerHooks[] = [];
  const tokenPath = path.join(dir, "token");
  // Flotilla's routes need the host, which the graph builds: the server reaches them through this late door.
  let routes: FlotillaRoutes | null = null;
  const { store, host, starter, server } = composeForTest({
    dir,
    tokenPath,
    routines: false,
    host: {
      runnerFactory: (_s, h): Runner => {
        hooks.push(h);
        return {
          canSteer: false,
          send: async () => h.onStatus("working"),
          steer: async () => false,
          interrupt: async () => {},
          setPermissionMode: async () => {},
          close: async () => {},
        };
      },
    },
    workspaces: { squeakRoot: path.join(dir, "ws") },
    ...(on ? { flotillaMount: { handle: (ctx) => routes!.handle(ctx) } } : {}),
  });
  const service = new FlotillaService({
    store: new RtdbRest(dbUrl),
    supportDir: dir,
    account: named("Me"),
    nest: "mac",
    location: { provider: "firebase", databaseUrl: dbUrl },
    // What the real host does for a local Pond's Delete: Remove from Squeak.
    removeProject: async (id) => void store.removeProject(id),
  });
  const bridge = new FlotillaBridge(service, hostPortFor({ host, store, tools: {} as never }), { flushMs: 60_000 });
  bridge.start();
  routes = new FlotillaRoutes({
    service,
    bridge,
    remoteOf: async () => remote,
    startOwn: async () => {
      throw new Error("unused");
    },
    heartbeatMs: 50,
    ...(extra?.({ host, store, starter }) ?? {}),
  });
  const port = await server.start();
  cleanups.push(async () => {
    bridge.stop();
    service.stop();
    await server.stop();
    await host.stop();
    await rtdb.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const token = fs.readFileSync(tokenPath, "utf8").trim();
  const call = async (method: string, url: string, body?: unknown, t: string | null = token) => {
    const res = await fetch(`http://127.0.0.1:${port}${url}`, {
      method,
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(t ? { "x-squeak-token": t } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null, headers: res.headers };
  };
  return { call, port, token, host, store, hooks, rtdb, service };
}

describe("flotilla routes", () => {
  it("is token-gated, has no CORS header, and makes and shows a pond", async () => {
    const h = await boot(true);
    expect((await h.call("GET", "/native/ponds", undefined, null)).status).toBe(401);
    expect((await h.call("GET", "/native/ponds", undefined, "wrong")).status).toBe(401);
    const made = await h.call("POST", "/native/ponds", { name: "Site", rootPath: "/x", projectId: "proj-9" });
    expect(made.status).toBe(201);
    expect(made.headers.get("access-control-allow-origin")).toBeNull();
    const id = made.json.pond.id as string;
    expect(made.json.pond.gitRemote).toBe("git@github.com:a/b.git");
    // Local only: the list says which project the pond came from; no document in the store does.
    expect(made.json.pond.projectId).toBe("proj-9");
    expect((await h.call("GET", "/native/ponds")).json.ponds[0].projectId).toBe("proj-9");
    expect((await h.call("GET", "/native/ponds")).json.ponds).toHaveLength(1);
    const view = await h.call("GET", `/native/ponds/${id}`);
    expect(view.json.members).toHaveLength(1);
    expect(view.json.me.role).toBe("owner");
    expect((await h.call("GET", "/native/ponds/nope")).status).toBe(404);
    // The old ways in are gone: no code, no link, no join request, no approval route.
    expect((await h.call("POST", `/native/ponds/${id}/invites/email`, { emails: ["a@b.co"] })).status).toBe(404);
    expect((await h.call("POST", `/native/ponds/${id}/invites`, { role: "member", short: true })).status).toBe(400);
    expect((await h.call("DELETE", `/native/ponds/${id}/invites/anything`)).status).toBe(404);
    // The one way in is email: People, and an invite by address (this Mac has no relay here, so it says so).
    const people = await h.call("GET", `/native/ponds/${id}/people`);
    expect(people.status).toBe(200);
    expect(people.json).toMatchObject({ cap: 10, invites: [] });
    expect(people.json.members).toHaveLength(1);
    const sent = await h.call("POST", `/native/ponds/${id}/invites`, { emails: ["a@b.co"], role: "member" });
    expect([sent.status, sent.json.error]).toEqual([
      503,
      "Invites need Squeak's cloud. Sign in to Squeak, then try again.",
    ]);
    expect((await h.call("POST", `/native/ponds/${id}/invites`, { emails: "a@b.co" })).status).toBe(400);
    expect((await h.call("POST", `/native/ponds/${id}/invites/i1/resend`, {})).status).toBe(503);
    expect((await h.call("POST", `/native/ponds/${id}/invites/i1/explode`, {})).status).toBe(404);
    expect((await h.call("POST", "/native/ponds/join", { code: "x" })).status).toBe(404);
    expect((await h.call("POST", `/native/ponds/${id}/joins/nobody`, { approve: true })).status).toBe(404);
    expect((await h.call("POST", `/native/ponds/${id}/cancel-join`, { pondId: id })).status).toBe(404);
    // The invited person's routes: no cloud, nothing waiting, and Join or Decline say what is missing instead of pretending.
    expect((await h.call("GET", "/native/ponds/invitations")).json).toEqual({ invitations: [], stale: false });
    expect((await h.call("POST", "/native/ponds/invitations/i1/join", {})).status).toBe(503);
    expect((await h.call("POST", "/native/ponds/invitations/i1/decline", {})).status).toBe(503);
    expect((await h.call("POST", "/native/ponds/invitations/i1/explode", {})).status).toBe(404);
  });

  it("POST /ponds/local makes a local pond once", async () => {
    const h = await boot(true, "git@github.com:a/b.git", () => ({
      projects: () => [{ id: "proj-c", name: "Conductor repo", rootPath: "/tmp/c" }],
    }));
    // A name is never a pond: only a project id is accepted.
    const byName = await h.call("POST", "/native/ponds/local", { name: "Conductor repo" });
    expect(byName.status).toBe(400);
    expect(byName.json.error).toMatch(/project/);
    expect((await h.call("POST", "/native/ponds/local", { projectId: "nope" })).status).toBe(404);
    const one = await h.call("POST", "/native/ponds/local", { projectId: "proj-c" });
    const two = await h.call("POST", "/native/ponds/local", { projectId: "proj-c", name: "ignored" });
    expect(one.status).toBe(200);
    expect(one.json.pond.local).toBe(true);
    expect(two.json.pond.id).toBe(one.json.pond.id);
    const list = await h.call("GET", "/native/ponds");
    expect(list.json.ponds).toHaveLength(1);
    expect(list.json.cloud).toBe(true);
    expect((await h.call("GET", "/native/ponds")).json.ponds[0].local).toBe(true);
  });

  it("shares a chat, serves its events, and takes a message from its starter", async () => {
    const h = await boot(true);
    const id = (await h.call("POST", "/native/ponds", { name: "Site", projectId: "proj-Site" })).json.pond.id as string;
    const s = h.store.createSession({
      cwd: "/w",
      agent: "claude",
      model: "m",
      permissionMode: "default",
      title: "Chat",
    });
    const shared = await h.call("POST", `/native/ponds/${id}/share`, { sessionId: s.id });
    expect(shared.status).toBe(201);
    const tid = shared.json.thread.id as string;
    expect((await h.call("POST", `/native/ponds/${id}/share`, {})).status).toBe(400);
    // A private share says so in its own answer.
    const hidden = await h.call("POST", `/native/ponds/${id}/share`, { sessionId: s.id, private: true });
    expect(hidden.json.thread.private).toBe(true);
    const sent = await h.call("POST", `/native/ponds/${id}/threads/${tid}/messages`, { text: "hello" });
    expect(sent.json).toEqual({ ok: true, queued: false, state: "sent", line: "Sent." });
  });

  it("Delete on a local Pond is Remove from Squeak: the project and the row leave together, nothing is made again (#142)", async () => {
    const h = await boot(true, null, ({ store }) => ({ projects: () => store.listProjects() }));
    const project = h.store.createProject({ name: "Folder", rootPath: os.tmpdir(), defaultBranch: "main" });
    const first = (await h.call("GET", "/native/ponds")).json.ponds;
    expect(first).toHaveLength(1);
    const row = first[0];
    expect(row).toMatchObject({ local: true, sharing: "local", projectId: project.id });
    expect(row.endOffer).toMatchObject({
      primary: "delete",
      words: { menu: "Remove from Squeak…", title: "Remove Folder from Squeak?" },
    });

    // Only what the row offers is accepted.
    expect((await h.call("POST", `/native/ponds/${row.id}/end`, { kind: "leave" })).status).toBe(409);
    expect((await h.call("POST", `/native/ponds/${row.id}/end`, { kind: "delete" })).status).toBe(200);
    expect(h.store.getProject(project.id)).toBeFalsy();
    expect((await h.call("GET", "/native/ponds")).json.ponds).toEqual([]);
  });

  it("Where a Pond lives: sharing puts it on my devices with the project's open chats, unshare is token-gated and takes it back", async () => {
    const h = await boot(true, null, ({ store }) => ({ projects: () => store.listProjects() }));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "where-it-lives-"));
    cleanups.push(async () => fs.rmSync(dir, { recursive: true, force: true }));
    const project = h.store.createProject({ name: "Folder", rootPath: dir, defaultBranch: "main" });
    const mk = (title: string) =>
      h.store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title });
    const open = mk("open chat");
    const archived = mk("archived chat");
    h.store.setArchivedAt(archived.id, new Date().toISOString());
    const other = h.store.createProject({ name: "Other", rootPath: os.tmpdir(), defaultBranch: "main" });
    h.store.createSession({
      cwd: os.tmpdir(),
      agent: "claude",
      model: "m",
      permissionMode: "default",
      title: "elsewhere",
    });
    void other;
    const rowOf = async () =>
      (await h.call("GET", "/native/ponds")).json.ponds.find((p: { projectId?: string }) => p.projectId === project.id);
    const id = (await rowOf()).id as string;
    expect(await rowOf()).toMatchObject({ audience: "mac", sharing: "local" });

    const shared = await h.call("POST", `/native/ponds/${id}/sharing`, { pondId: id });
    expect(shared.status).toBe(200);
    expect(shared.json).toMatchObject({ sharing: "shared", chats: { shared: 1, failed: 0 } });
    expect(await rowOf()).toMatchObject({ audience: "devices", sharing: "shared" });
    expect(h.service.threadOfSession(id, open.id)).toMatchObject({ title: "open chat", private: false });
    expect(h.service.threadOfSession(id, archived.id)).toBeNull();

    expect((await h.call("POST", `/native/ponds/${id}/unshare`, { pondId: id }, null)).status).toBe(401);
    const back = await h.call("POST", `/native/ponds/${id}/unshare`, { pondId: id });
    expect(back.status).toBe(200);
    expect(back.json).toMatchObject({ sharing: "local" });
    expect(await rowOf()).toMatchObject({ id, audience: "mac", sharing: "local", local: true });
  });

  it("a Viewer cannot start a Duck over the route: the plan's sentence, 403, nothing started", async () => {
    const started: string[] = [];
    const h = await boot(true, null, ({ store }) => ({
      projects: () => store.listProjects(),
      starter: {
        startInPond: async (projectId) => {
          started.push(projectId);
          return null;
        },
      },
    }));
    const project = h.store.createProject({ name: "Folder", rootPath: os.tmpdir(), defaultBranch: "main" });
    const pond = (await h.call("POST", "/native/ponds", { name: "Folder", projectId: project.id })).json.pond;
    // The Pond as a Viewer's Mac holds it.
    (h.service as unknown as { pondsFile: { data: { ponds: Record<string, { role: string }> } } }).pondsFile.data.ponds[
      pond.id
    ]!.role = "viewer";
    const r = await h.call("POST", `/native/ponds/${pond.id}/threads`, { text: "t", agent: "claude", model: "m" });
    expect(r.status).toBe(403);
    expect(r.json.error).toBe("Viewers can’t start Ducks.");
    expect(started).toEqual([]);
  });

  it("an own thread starts in the pond's project on this Mac, with or without a remote", async () => {
    const started: string[] = [];
    const h = await boot(true, null, ({ host, store }) => ({
      projects: () => store.listProjects(),
      starter: {
        startInPond: async (projectId) => {
          started.push(projectId);
          return host.create({ cwd: os.tmpdir(), agent: "claude", model: "m", permissionMode: "default" });
        },
      },
    }));
    const project = h.store.createProject({ name: "Folder", rootPath: os.tmpdir(), defaultBranch: "main" });
    const pond = (await h.call("POST", "/native/ponds", { name: "Folder", projectId: project.id })).json.pond;
    const listed = (await h.call("GET", "/native/ponds")).json.ponds.find((p: { id: string }) => p.id === pond.id);
    expect(listed.canStartHere).toBe(true);
    expect(listed.gitRemote).toBeUndefined();
    const r = await h.call("POST", `/native/ponds/${pond.id}/threads`, { text: "t", agent: "claude", model: "m" });
    expect(r.status).toBe(201);
    expect(started).toEqual([project.id]);
    const odd = await h.call("POST", `/native/ponds/${pond.id}/threads`, {
      text: "t",
      agent: "claude",
      model: "m",
      x: 1,
    });
    expect(odd.status).toBe(400);
  });

  it("the Owner sets the Pond policy over the route, and the pond view carries it with me.can", async () => {
    const h = await boot(true, null);
    const pond = (await h.call("POST", "/native/ponds", { name: "Pol", projectId: "proj-Pol" })).json.pond;
    const first = (await h.call("GET", `/native/ponds/${pond.id}`)).json;
    expect(first.policy).toEqual({ reachDucks: "room", startDucks: "room" });
    expect(first.me.can).toMatchObject({ "set-policy": true, "message-duck": true });
    expect(first.me.askable).toEqual([]);
    const set = await h.call("POST", `/native/ponds/${pond.id}/policy`, { reachDucks: "direct" });
    expect(set.status).toBe(200);
    expect(set.json).toEqual({ reachDucks: "direct", startDucks: "room" });
    expect((await h.call("GET", `/native/ponds/${pond.id}`)).json.policy.reachDucks).toBe("direct");
    expect((await h.call("POST", `/native/ponds/${pond.id}/policy`, { reachDucks: "sometimes" })).status).toBe(400);
    expect((await h.call("POST", `/native/ponds/${pond.id}/policy`, { nonsense: 1 })).status).toBe(400);
  });

  it("answering a request is token-gated route work: an unknown request is a 404, a bad body a 400 (13.2b)", async () => {
    const h = await boot(true, null);
    const pond = (await h.call("POST", "/native/ponds", { name: "Ans", projectId: "proj-Ans" })).json.pond;
    const base = `/native/ponds/${pond.id}/requests/nope-key-0001`;
    expect((await h.call("POST", `${base}/allow-once`, { pondId: pond.id })).status).toBe(404);
    expect((await h.call("POST", `${base}/always-allow`, { pondId: pond.id })).status).toBe(404);
    expect((await h.call("POST", `${base}/decline`, { pondId: pond.id, reason: "Not now" })).status).toBe(404);
    expect((await h.call("POST", `${base}/allow-once`, {})).status).toBe(400);
    expect((await h.call("POST", `${base}/allow-once`, { pondId: pond.id, reason: "x" })).status).toBe(400);
    expect((await h.call("POST", `${base}/decline`, { pondId: pond.id, reason: 5 })).status).toBe(400);
  });

  it("the Owner declines an open request over the route with a bounded reason; a second answer is a 409 (13.2b)", async () => {
    const h = await boot(true, null);
    const pond = (await h.call("POST", "/native/ponds", { name: "Dec", projectId: "proj-Dec" })).json.pond;
    const seed = (key: string) => {
      const file = (
        h.service as unknown as { pondsFile: { data: { ponds: Record<string, { requests?: unknown[] }> } } }
      ).pondsFile;
      file.data.ponds[pond.id]!.requests = [
        ...(file.data.ponds[pond.id]!.requests ?? []),
        {
          key,
          requestId: key,
          memberId: "M1",
          name: "Mia",
          action: "start-duck",
          text: "do it",
          at: Date.now(),
          state: "open",
        },
      ];
    };
    seed("req-decline-0001");
    const base = `/native/ponds/${pond.id}/requests/req-decline-0001`;
    const done = await h.call("POST", `${base}/decline`, { pondId: pond.id, reason: "r".repeat(500) });
    expect(done.status).toBe(200);
    expect(done.json).toEqual({ key: "req-decline-0001", state: "declined" });
    expect((await h.call("POST", `${base}/decline`, { pondId: pond.id })).status).toBe(409);
    expect((await h.call("POST", `${base}/allow-once`, { pondId: pond.id })).status).toBe(409);
    // No token, no answer.
    expect((await h.call("POST", `${base}/decline`, { pondId: pond.id }, null)).status).toBe(401);
    // Allowing a request whose person is no longer a member drops it (409) rather than starting anything.
    seed("req-gone-0002");
    const gone = await h.call("POST", `/native/ponds/${pond.id}/requests/req-gone-0002/allow-once`, {
      pondId: pond.id,
    });
    expect(gone.status).toBe(409);
    expect(
      (await h.call("POST", `/native/ponds/${pond.id}/requests/req-gone-0002/allow-once`, { pondId: pond.id })).status,
    ).toBe(404);
  });

  it("streams `changed` with no content", async () => {
    const h = await boot(true);
    const got = await new Promise<string>((resolve, reject) => {
      const req = http.get(
        `http://127.0.0.1:${h.port}/native/ponds/stream`,
        { headers: { "x-squeak-token": h.token } },
        (res) => {
          let buf = "";
          res.setEncoding("utf8");
          res.on("data", (c: string) => {
            buf += c;
            if (buf.includes("event: changed")) {
              req.destroy();
              resolve(buf);
            }
          });
          void h.call("POST", "/native/ponds", { name: "S", projectId: "proj-S" }).then(async (r) => {
            const pondId = r.json.pond.id as string;
            // A change in the store wakes a pass, which announces it.
            await fetch(`http://127.0.0.1:${h.port}/native/ponds/${pondId}/presence`, {
              method: "POST",
              headers: { "content-type": "application/json", "x-squeak-token": h.token },
              body: "{}",
            }).catch(() => undefined); // the test may already have finished and torn the server down
          });
        },
      );
      req.on("error", reject);
      setTimeout(() => reject(new Error("no event")), 4000);
    });
    expect(got).toMatch(/event: changed\ndata: \{"pondId":"[A-Za-z0-9_-]+"\}/);
    expect(got).not.toContain("Site");
  });
});

// The start answer per Pond kind (spec 22, docs/specs/22-start-a-duck.md): one fixture, read by the daemon and the Mac
// tests. These are the Owner's cases, asked of today's real route: the ponds list's `canStartHere` (what the Mac's
// "Start a duck" reads). Member and Viewer cases are in shared-diff-start.test.ts.
interface StartCase {
  name: string;
  pond: {
    kind: "git" | "folder";
    remote: boolean;
    shared: boolean;
    role: "owner" | "member" | "viewer";
    heldHere: boolean;
    startDucks?: "room" | "members";
  };
  answer: {
    may: boolean;
    runsOn: "here" | "owner" | null;
    where: string | null;
    refusal: null | { reason: string; sentence: string };
  };
}

describe("starting a Duck in a shared Pond", () => {
  it("publishes the thread to the cloud store, and answers 201 with a warning when that step fails after the Duck runs", async () => {
    const h = await boot(true, null, ({ host, store }) => ({
      projects: () => store.listProjects(),
      starter: {
        startInPond: async () =>
          host.create({ cwd: os.tmpdir(), agent: "claude", model: "m", permissionMode: "default" }),
      },
    }));
    const project = h.store.createProject({ name: "Site", rootPath: os.tmpdir(), defaultBranch: "main" });
    const id = (await h.call("POST", "/native/ponds", { name: "Site", projectId: project.id })).json.pond.id as string;
    const body = { text: "hi", agent: "claude", model: "m", main: true };
    const ok = await h.call("POST", `/native/ponds/${id}/threads`, body);
    expect(ok.status).toBe(201);
    expect(ok.json.warning).toBeUndefined();
    expect(ok.json.thread.id).toBeTruthy();
    // The cloud goes away: the Duck still starts, the answer is still 201, and the failed step is named.
    await h.rtdb.stop();
    const late = await h.call("POST", `/native/ponds/${id}/threads`, body);
    expect(late.status).toBe(201);
    expect(late.json.warning.step).toBe("publish");
    expect(late.json.warning.sentence).toEqual(expect.any(String));
    expect(late.json.thread.sessionId).toBeTruthy();
  });
});
