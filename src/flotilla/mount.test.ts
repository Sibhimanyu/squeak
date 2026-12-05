import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FakeRtdb } from "../remote/fake-rtdb.js";
import { RtdbRest } from "../remote/rtdb-rest.js";
import { ChatStarter, NO_PROJECT_HERE } from "../native/chat-starter.js";
import { SessionHost } from "../native/host.js";
import { NativeServer } from "../native/server.js";
import { NativeStore } from "../native/store.js";
import type { Runner, RunnerHooks } from "../native/types.js";
import { WorkspaceManager } from "../native/workspaces.js";
import { FlotillaBridge } from "./bridge.js";
import { flotillaEnabled, hostPortFor } from "./index.js";
import { FlotillaRoutes, type MountDeps, type PondRow } from "./mount.js";
import { FlotillaService, type PondView } from "./service.js";
import { ASK_OWNERS_MAC } from "./sentences.js";
import { START_FROM_ROOM } from "../shared/pond-policy.js";
import { named } from "./named-account.test-fixture.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function boot(
  on: boolean,
  remote: string | null = "git@github.com:a/b.git",
  extra?: (h: { host: SessionHost; store: NativeStore }) => Partial<MountDeps>,
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flotilla-srv-"));
  const rtdb = new FakeRtdb();
  const dbUrl = await rtdb.start();
  const store = new NativeStore(":memory:");
  const hooks: RunnerHooks[] = [];
  const host = new SessionHost({
    store,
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
  const routes = new FlotillaRoutes({
    service,
    bridge,
    remoteOf: async () => remote,
    startOwn: async () => {
      throw new Error("unused");
    },
    heartbeatMs: 50,
    ...(extra?.({ host, store }) ?? {}),
  });
  const tokenPath = path.join(dir, "token");
  const server = new NativeServer({
    host,
    store,
    workspaces: new WorkspaceManager({ store, workspacesRoot: path.join(dir, "ws") }),
    tokenPath,
    port: 0,
    routines: false,
    ...(on ? { flotilla: routes } : {}),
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
  it("is on unless SQUEAK_FLOTILLA=off", () => {
    expect(flotillaEnabled({})).toBe(true);
    expect(flotillaEnabled({ SQUEAK_FLOTILLA: "off" })).toBe(false);
    expect(flotillaEnabled({ SQUEAK_FLOTILLA: "on" })).toBe(true);
  });

  it("the routes do not exist when it is off", async () => {
    const h = await boot(false);
    expect((await h.call("GET", "/native/ponds")).status).toBe(404);
    expect((await h.call("POST", "/native/ponds", { name: "x", projectId: "proj-x" })).status).toBe(404);
    expect((await h.call("GET", "/native/sessions")).status).toBe(200);
  });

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

  it("an own thread needs the project here or the pond's remote, and refuses with the plan's sentence", async () => {
    const h = await boot(true, null);
    const id = (await h.call("POST", "/native/ponds", { name: "NoRemote", projectId: "proj-NoRemote" })).json.pond
      .id as string;
    const r = await h.call("POST", `/native/ponds/${id}/threads`, { text: "t", agent: "claude", model: "m" });
    expect(r.status).toBe(409);
    expect(r.json.error).toBe(NO_PROJECT_HERE);
    expect(r.json.error).toBe(
      (await h.call("GET", "/native/ponds")).json.ponds.find((p: { id: string }) => p.id === id).start.refusal.sentence,
    );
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

  describe("D1: the route accepts exactly when the list's answer is runsOn here, with the same facts", () => {
    type PondData = { ponds: Record<string, { role: string; local?: boolean; policy?: unknown }> };
    async function memberPond(startDucks: "room" | "members", held = true) {
      const started: string[] = [];
      const h = await boot(true, null, ({ store }) => ({
        projects: () => (held ? store.listProjects() : []),
        starter: {
          startInPond: async (projectId) => {
            started.push(projectId);
            return null;
          },
        },
      }));
      const project = h.store.createProject({ name: "Folder", rootPath: os.tmpdir(), defaultBranch: "main" });
      const pond = (await h.call("POST", "/native/ponds", { name: "Folder", projectId: project.id })).json.pond;
      // The Pond as a Member's Mac holds it: shared, not the Owner's.
      const row = (h.service as unknown as { pondsFile: { data: PondData } }).pondsFile.data.ponds[pond.id]!;
      row.role = "member";
      row.local = false;
      row.policy = { reachDucks: "room", startDucks };
      const listed = async () =>
        (await h.call("GET", "/native/ponds")).json.ponds.find((p: { id: string }) => p.id === pond.id);
      return { h, pond, started, listed };
    }
    const post = (h: Awaited<ReturnType<typeof boot>>, id: string) =>
      h.call("POST", `/native/ponds/${id}/threads`, { text: "t", agent: "claude", model: "m" });

    it("runsOn owner: the list offers the ask, the route says to ask the Owner's Mac and starts nothing", async () => {
      const { h, pond, started, listed } = await memberPond("members");
      expect(await listed()).toMatchObject({ canStartHere: false, start: { may: true, runsOn: "owner" } });
      const r = await post(h, pond.id);
      expect([r.status, r.json.error]).toEqual([403, ASK_OWNERS_MAC]);
      expect(started).toEqual([]);
    });

    it("a real refusal: the route sends exactly the list's refusal sentence", async () => {
      const { h, pond, started, listed } = await memberPond("room");
      const refusal = (await listed()).start.refusal;
      expect(refusal.sentence).toBe(START_FROM_ROOM);
      const r = await post(h, pond.id);
      expect([r.status, r.json.error]).toEqual([403, refusal.sentence]);
      expect(started).toEqual([]);
    });

    it("the same facts: a project this Mac does not hold is refused as the list says (not-held, 409)", async () => {
      const { h, pond, listed } = await memberPond("members", false);
      const start = (await listed()).start;
      // A Member who cannot hold it still asks the Owner's Mac: the list says owner, the route says ask.
      expect(start).toMatchObject({ may: true, runsOn: "owner" });
      expect((await post(h, pond.id)).json.error).toBe(ASK_OWNERS_MAC);
      const owner = await boot(true, null, () => ({ projects: () => [] }));
      const p = (await owner.call("POST", "/native/ponds", { name: "Gone", projectId: "proj-Gone" })).json.pond;
      const listed2 = (await owner.call("GET", "/native/ponds")).json.ponds[0];
      const r = await post(owner, p.id);
      expect([r.status, r.json.error]).toEqual([409, listed2.start.refusal.sentence]);
    });

    it("every row of the list carries `start`, for every role", async () => {
      const { h } = await memberPond("room");
      for (const row of (await h.call("GET", "/native/ponds")).json.ponds) expect(row.start).toBeTruthy();
    });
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

  it("an own thread takes effort, mode and split like a normal chat, and a private one is never published shared", async () => {
    const specs: Array<Record<string, unknown>> = [];
    const h = await boot(true, null, ({ host, store }) => ({
      projects: () => store.listProjects(),
      starter: {
        startInPond: async (_p, spec) => {
          specs.push(spec as unknown as Record<string, unknown>);
          return host.create({ cwd: os.tmpdir(), agent: "claude", model: "m", permissionMode: "default" });
        },
      },
    }));
    const published: Array<{ private: boolean | undefined }> = [];
    const original = FlotillaService.prototype.publishThread;
    const spy = vi.spyOn(FlotillaService.prototype, "publishThread").mockImplementation(function (
      this: FlotillaService,
      ...a
    ) {
      published.push({ private: (a[1] as { private?: boolean }).private });
      return original.apply(this, a);
    });
    cleanups.push(async () => spy.mockRestore());
    const project = h.store.createProject({ name: "Folder", rootPath: os.tmpdir(), defaultBranch: "main" });
    const pond = (await h.call("POST", "/native/ponds", { name: "Folder", projectId: project.id })).json.pond;
    const url = `/native/ponds/${pond.id}/threads`;
    const r = await h.call("POST", url, {
      text: "t",
      agent: "claude",
      model: "m",
      effort: "high",
      permissionMode: "plan",
      split: { code: "haiku" },
      private: true,
    });
    expect(r.status).toBe(201);
    expect(r.json.thread.private).toBe(true);
    expect(published).toEqual([{ private: true }]);
    expect(specs[0]).toMatchObject({ effort: "high", permissionMode: "plan" });
    expect(String(specs[0]!.agentPrefix)).not.toBe("undefined");
    // validated like the normal create
    for (const bad of [
      { private: "yes" },
      { effort: 3 },
      { permissionMode: 1 },
      { split: { code: "nope" } },
      { agent: "codex", split: { code: "haiku" } },
    ]) {
      expect((await h.call("POST", url, { text: "t", agent: "claude", model: "m", ...bad })).status).toBe(400);
    }
    // not private by default
    await h.call("POST", url, { text: "t", agent: "claude", model: "m" });
    expect(published[1]).toEqual({ private: false });
  });

  it("falls back to the remote when the project is not here, and refuses with neither", async () => {
    const h = await boot(true, "git@github.com:a/b.git", ({ host }) => ({
      startOwn: async () => ({
        sessionId: (await host.create({ cwd: os.tmpdir(), agent: "claude", model: "m", permissionMode: "default" })).id,
      }),
    }));
    const withRemote = (await h.call("POST", "/native/ponds", { name: "R", projectId: "proj-R" })).json.pond;
    expect((await h.call("GET", "/native/ponds")).json.ponds[0].canStartHere).toBe(true);
    const ok = await h.call("POST", `/native/ponds/${withRemote.id}/threads`, {
      text: "t",
      agent: "claude",
      model: "m",
    });
    expect(ok.status).toBe(201);
    const none = await boot(true, null);
    const bare = (await none.call("POST", "/native/ponds", { name: "Bare", projectId: "proj-Bare" })).json.pond;
    expect((await none.call("GET", "/native/ponds")).json.ponds[0].canStartHere).toBe(false);
    const refused = await none.call("POST", `/native/ponds/${bare.id}/threads`, {
      text: "t",
      agent: "claude",
      model: "m",
    });
    expect(refused.status).toBe(409);
    expect(refused.json.error).toBe(NO_PROJECT_HERE);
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

  it("the policy route takes runOwnDucks (Beta, 26.1): validated, signed, kept when another setting changes", async () => {
    const h = await boot(true, null);
    const pond = (await h.call("POST", "/native/ponds", { name: "Own", projectId: "proj-Own" })).json.pond;
    const url = `/native/ponds/${pond.id}/policy`;
    const set = await h.call("POST", url, { runOwnDucks: "members" });
    expect(set.status).toBe(200);
    expect(set.json).toEqual({ reachDucks: "room", startDucks: "room", runOwnDucks: "members" });
    // Another setting changing does not drop it.
    expect((await h.call("POST", url, { reachDucks: "direct" })).json.runOwnDucks).toBe("members");
    expect((await h.call("POST", url, { runOwnDucks: "everyone" })).status).toBe(400);
    expect((await h.call("POST", url, { overrides: { nobody: { runOwnDucks: "off" } } })).status).toBe(404);
    const view = (await h.call("GET", `/native/ponds/${pond.id}`)).json;
    expect(view.policy.runOwnDucks).toBe("members");
    expect(view.me.policy).toMatchObject({ runOwnDucks: "members", custom: { runOwnDucks: false } });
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

  it("every row of the list carries canStartHere as a boolean, and the view carries me.can and the offer", async () => {
    const h = await boot(true, null, ({ store }) => ({ projects: () => store.listProjects() }));
    h.store.createProject({ name: "One", rootPath: os.tmpdir(), defaultBranch: "main" });
    await h.call("POST", "/native/ponds", { name: "Two", projectId: "proj-Two" });
    const rows = (await h.call("GET", "/native/ponds")).json.ponds as PondRow[];
    expect(rows.length).toBeGreaterThanOrEqual(2);
    for (const row of rows) {
      expect(typeof row.canStartHere).toBe("boolean");
      expect(typeof row.statusLine).toBe("string");
      expect(row.endOffer.primary).toBeTruthy();
    }
    const view = (await h.call("GET", `/native/ponds/${rows[0]!.id}`)).json as PondView;
    expect(view.me.can).toBeTypeOf("object");
    expect(view.pond.endOffer.primary).toBeTruthy();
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

describe("the host's allow rules do not cover a member's turn", () => {
  it("never auto-allows while a guest turn runs, and does again after", async () => {
    const h = await boot(false);
    const s = h.store.createSession({ cwd: "/w", agent: "claude", model: "m", permissionMode: "default" });
    await h.host.send(s.id, "go");
    const hooks = h.hooks[0]!;
    h.store.addRule(s.id, { kind: "tool", value: "Read" });
    expect(hooks.tryAutoAllow?.("tool", { toolName: "Read", input: {} })).toBe(true);
    h.host.setGuestTurn(s.id, true);
    expect(hooks.tryAutoAllow?.("tool", { toolName: "Read", input: {} })).toBe(false);
    h.host.setGuestTurn(s.id, false);
    expect(hooks.tryAutoAllow?.("tool", { toolName: "Read", input: {} })).toBe(true);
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
const startCases = (
  JSON.parse(fs.readFileSync(new URL("../native/fixtures/start-answers.json", import.meta.url), "utf8")) as {
    cases: StartCase[];
  }
).cases;

describe("start answers: the Owner's Pond kinds, as the ponds list answers them today", () => {
  it("the fixture is well formed: a stream is never required, a refusal has a reason and a sentence", () => {
    expect(startCases.length).toBeGreaterThanOrEqual(9);
    for (const c of startCases) {
      expect(c.answer.where === "pond" || (!c.answer.may && c.answer.where === null), c.name).toBe(true);
      expect(Boolean(c.answer.refusal), c.name).toBe(!c.answer.may);
      if (c.answer.refusal) expect(c.answer.refusal.sentence.length, c.name).toBeGreaterThan(10);
    }
    const viewer = startCases.filter((c) => c.pond.role === "viewer");
    expect(new Set(viewer.map((c) => c.answer.refusal?.sentence)).size).toBe(1);
  });

  for (const c of startCases.filter((k) => k.pond.role === "owner")) {
    it(`${c.name}: may start, on this Mac, in the Pond's folder`, async () => {
      const h = await boot(true, c.pond.remote ? "git@github.com:a/b.git" : null, ({ store }) => ({
        projects: () => store.listProjects(),
      }));
      const project = h.store.createProject({
        name: "Pond",
        rootPath: os.tmpdir(),
        defaultBranch: "main",
        kind: c.pond.kind,
      });
      // Shared = published to the cloud with the Owner in it; not shared = the local Pond the list makes for any project.
      if (c.pond.shared) await h.call("POST", "/native/ponds", { name: "Pond", projectId: project.id });
      const listed = (await h.call("GET", "/native/ponds")).json.ponds[0];
      expect(Boolean(listed.local)).toBe(!c.pond.shared);
      const may = listed.canStartHere === true;
      // One answer (02.3b): the list's flag is the service's `startAnswer` being "this-mac".
      expect(may).toBe(h.service.startAnswer(listed.id, undefined, { heldHere: true }).where === "this-mac");
      expect({ may, runsOn: may ? "here" : null }).toEqual({ may: c.answer.may, runsOn: c.answer.runsOn });
      // The one answer the list now carries (spec 22.2): the fixture's, plus a default model.
      const { defaults, ...answer } = listed.start;
      expect(answer).toEqual(c.answer);
      expect(defaults).toMatchObject({ agent: "claude" });
      expect(typeof defaults.model).toBe("string");
    });
  }

  it("StuTalk (an empty folder Pond, local, Owner): the list carries start and keeps canStartHere", async () => {
    const h = await boot(true, null, ({ store }) => ({ projects: () => store.listProjects() }));
    h.store.createProject({ name: "StuTalk", rootPath: os.tmpdir(), defaultBranch: "main", kind: "folder" });
    const pond = (await h.call("GET", "/native/ponds")).json.ponds[0];
    expect(pond.local).toBe(true);
    expect(pond.start).toMatchObject({ may: true, runsOn: "here", where: "pond", refusal: null });
    expect(pond.canStartHere).toBe(true);
  });
});

describe("22.6: the Mac decodes the daemon's real ponds list for every start case", () => {
  // The fixtures the Swift `StartListFixtureTests` decode through PondsClient: this test is their only author, so Swift
  // reads what the route really sent. Ids are fixed so a rerun changes nothing.
  const out = new URL("../../macos/Tests/SqueakMacCoreTests/Fixtures/ponds/", import.meta.url);
  const slug = (n: string) =>
    n
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60);

  const pinnedTints = [
    "#E5604D",
    "#7DA33B",
    "#E8A33D",
    "#4C8DF6",
    "#4C8DF6",
    "#4C8DF6",
    "#E5604D",
    "#3FB68B",
    "#4C8DF6",
  ];

  startCases.forEach((c, i) => {
    it(`${c.name}: the real GET /native/ponds row carries the fixture's answer`, async () => {
      const h = await boot(true, c.pond.remote ? "git@github.com:a/b.git" : null, ({ store }) => ({
        projects: () => store.listProjects(),
      }));
      let pondId: string;
      if (c.pond.heldHere) {
        h.store.createProject({ name: "Pond", rootPath: os.tmpdir(), defaultBranch: "main", kind: c.pond.kind });
        if (c.pond.shared) {
          const project = h.store.listProjects()[0]!;
          await h.call("POST", "/native/ponds", { name: "Pond", projectId: project.id });
        }
        pondId = (await h.call("GET", "/native/ponds")).json.ponds[0].id;
      } else {
        pondId = (await h.call("POST", "/native/ponds", { name: "Pond", projectId: "proj-elsewhere" })).json.pond.id;
      }
      // The Pond as this person's Mac holds it: their role and the Pond's policy for starting Ducks.
      const held = (
        h.service as unknown as {
          pondsFile: { data: { ponds: Record<string, { role: string; policy?: Record<string, string> }> } };
        }
      ).pondsFile.data.ponds[pondId]!;
      held.role = c.pond.role;
      if (c.pond.startDucks) held.policy = { reachDucks: "room", startDucks: c.pond.startDucks };
      const row = (await h.call("GET", "/native/ponds")).json.ponds.find((p: { id: string }) => p.id === pondId);
      const { defaults, ...answer } = row.start;
      expect(answer).toEqual(c.answer);
      expect(defaults === null).toBe(!c.answer.may);
      // The tint is a hash of the Pond's random id, so the fixture pins the value each case already holds (#535).
      const stable = { ...row, id: "p", tint: pinnedTints[i], ...(row.projectId ? { projectId: "proj" } : {}) };
      const file = new URL(`start-list-${String(i + 1).padStart(2, "0")}-${slug(c.name)}.json`, out);
      const text = JSON.stringify({ case: c.name, ponds: [stable] }, null, 2) + "\n";
      if (process.env.UPDATE_FIXTURES === "1") {
        fs.mkdirSync(new URL(".", file), { recursive: true });
        fs.writeFileSync(file, text);
      }
      // A plain run never rewrites the committed fixture; it must match byte for byte.
      expect(fs.readFileSync(file, "utf8"), `${slug(c.name)} fixture drifted: rerun with UPDATE_FIXTURES=1`).toBe(text);
    });
  });
});

describe("starting a Duck in a local folder Pond (the owner's StuTalk)", () => {
  // Bug B (second report, spec 22): the Duck starts, then publishing it reaches the cloud-only store of a Pond that is only
  // on this Mac and throws LOCAL_ONLY ("This pond is only on this Mac until you invite someone."), which the Mac shows as
  // the start's failure with Try again. `FlotillaService.publishThread` (service.ts, `await this.put(pond, "threads", ...)`)
  // writes the thread document through `storeOf`, which refuses a local Pond.
  // Fixed in 22.3: a start is one operation, and cloud-only steps are skipped for a local Pond.
  it("reports no error: the start answers 201 with the thread, and the Duck is in the Pond's list", async () => {
    const h = await boot(true, null, ({ host, store }) => ({
      projects: () => store.listProjects(),
      starter: {
        startInPond: async () =>
          host.create({ cwd: os.tmpdir(), agent: "claude", model: "m", permissionMode: "default" }),
      },
    }));
    h.store.createProject({ name: "StuTalk", rootPath: os.tmpdir(), defaultBranch: "main", kind: "folder" });
    const pond = (await h.call("GET", "/native/ponds")).json.ponds[0];
    expect(pond.local).toBe(true);
    expect(pond.canStartHere).toBe(true);
    const r = await h.call("POST", `/native/ponds/${pond.id}/threads`, {
      text: "hi",
      agent: "claude",
      model: "m",
      main: true,
    });
    expect(r.json?.error ?? null).toBeNull();
    expect(r.status).toBe(201);
    // No warning rides along, and nothing about the Pond or the Duck says it needs a person or failed.
    expect(r.json.warning).toBeUndefined();
    expect(r.json.thread.state).not.toBe("error");
    expect(r.json.thread.state).not.toBe("waiting");
    // The Duck runs: its chat is in the native store, and the Pond kept its own record of it (the Mac draws a local
    // Pond's Ducks from its native chats, so the Pond's list row and page stay as they were).
    const sessionId = r.json.thread.sessionId as string;
    expect(h.store.getSession(sessionId)).toBeTruthy();
    expect(h.service.localThread(pond.id, r.json.thread.id)?.sessionId).toBe(sessionId);
    expect(h.service.threadOfSession(pond.id, sessionId)).not.toBeNull();
    const listed = (await h.call("GET", "/native/ponds")).json.ponds[0];
    expect(listed.needsYou).toBe(0);
    expect(listed.status).toBe("local");
    expect(listed.error).toBeUndefined();
  });

  it("StuTalk: an empty plain-folder local Pond lists start.may, then a start with no stream is 201 in the folder itself", async () => {
    // The real ChatStarter, not a stub: placement is what is under test (22.6, `ChatStarter.startInPond`).
    const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "stutalk-")));
    const h = await boot(true, null, ({ host, store }) => ({
      projects: () => store.listProjects(),
      starter: new ChatStarter({
        store,
        host,
        workspaces: new WorkspaceManager({ store, workspacesRoot: path.join(folder, "..", "ws-unused") }),
        placement: {} as never,
        room: { candidates: () => [] },
      }),
    }));
    h.store.createProject({ name: "StuTalk", rootPath: folder, defaultBranch: "main", kind: "folder" });
    const pond = (await h.call("GET", "/native/ponds")).json.ponds[0];
    expect(pond.local).toBe(true);
    expect(pond.start).toMatchObject({ may: true, runsOn: "here", where: "pond", refusal: null });
    // No stream, no place of any kind in the request.
    const r = await h.call("POST", `/native/ponds/${pond.id}/threads`, { text: "hi", agent: "claude", model: "m" });
    expect(r.json?.error ?? null).toBeNull();
    expect(r.status).toBe(201);
    expect(r.json.warning).toBeUndefined();
    const session = h.store.getSession(r.json.thread.sessionId as string)!;
    expect(session.cwd).toBe(folder);
    expect(session.workspaceId).toBeNull();
    const listed = (await h.call("GET", "/native/ponds")).json.ponds[0];
    expect(listed.error).toBeUndefined();
    expect(listed.needsYou).toBe(0);
  });

  it("a person's cloud-only action on it still refuses with the sentence", async () => {
    const h = await boot(true, null, () => ({
      projects: () => [{ id: "p-local", name: "StuTalk", rootPath: os.tmpdir() }],
    }));
    const made = await h.call("POST", "/native/ponds/local", { projectId: "p-local" });
    const r = await h.call("POST", `/native/ponds/${made.json.pond.id}/rotate-key`, { pondId: made.json.pond.id });
    expect(r.status).toBe(409);
    expect(r.json.error).toMatch(/only on this Mac/);
  });
});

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

describe("the ponds list asks for start defaults once per allowed Pond", () => {
  it("once for each Pond that may start, never twice", async () => {
    const asked: Array<string | null> = [];
    const h = await boot(true, null, ({ store }) => ({
      projects: () => store.listProjects(),
      startDefaults: (id) => {
        asked.push(id);
        return { agent: "claude", model: "m" };
      },
    }));
    for (const n of ["A", "B", "C"]) {
      h.store.createProject({
        name: n,
        rootPath: path.join(os.tmpdir(), `defaults-${n}`),
        defaultBranch: "main",
        kind: "folder",
      });
    }
    const ponds = (await h.call("GET", "/native/ponds")).json.ponds;
    expect(ponds).toHaveLength(3);
    expect(asked).toHaveLength(3);
    expect(new Set(asked).size).toBe(3);
  });
});

// The five are required in the types: a view or row built without one does not compile (spec 02.4).
describe("PondView types", () => {
  it("require me.can and the Pond's endOffer", () => {
    const pond = {
      id: "p",
      name: "P",
      role: "owner",
      memberCount: 1,
      threadCount: 0,
      needsYou: 0,
      tint: "#fff",
      status: "active",
      statusLine: "Shared.",
      endOffer: { primary: "delete", words: { menu: "m", title: "t", message: "m", button: "b" } },
    } as const;
    const view = {
      pond,
      members: [],
      threads: [],
      ripples: [],
      presence: [],
      holds: [],
      me: { id: "m", name: "Me", role: "owner", nest: null, can: {} },
    } satisfies PondView;
    // @ts-expect-error `me.can` is required
    const noCan: PondView = { ...view, me: { id: "m", name: "Me", role: "owner", nest: null } };
    // @ts-expect-error `endOffer` is required
    const noOffer: PondView = { ...view, pond: { ...pond, endOffer: undefined } };
    expect([noCan, noOffer]).toHaveLength(2);
  });
});
