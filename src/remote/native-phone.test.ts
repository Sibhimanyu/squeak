import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { REACH_DUCKS, START_DUCKS } from "../flotilla/permissions.js";
import { standingOf } from "../flotilla/pond-standing.js";
import { NativeStore } from "../native/store.js";
import { readPhoneImage } from "./phone-image.js";
import { describeRequest, NativePhone, type PhonePond } from "./native-phone.js";

// The stashed own-thread mode (docs/ponds.md): these tests exercise it, so it is on here.
process.env.SQUEAK_POND_OWN_THREADS = "on";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("describeRequest", () => {
  it("clips a plan and names a tool's command or path, never the whole input", () => {
    const plan = describeRequest({ id: "r", kind: "plan", summary: "s" }, { input: { plan: "p".repeat(5000) } });
    expect(plan.plan).toHaveLength(2000);
    expect(plan.chatRule).toBe(false);
    const tool = describeRequest(
      { id: "r", kind: "tool", summary: "s" },
      { toolName: "Bash", input: { command: "ls", secret: "no" } },
    );
    expect(tool).toMatchObject({ tool: "Bash", command: "ls", chatRule: true });
    expect(JSON.stringify(tool)).not.toContain("secret");
  });
});

describe("NativePhone", () => {
  it("takes the host's newest open request, and sends the token with every call", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-phone-"));
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, "token"), "tok\n");
    const seen: Array<{ url: string; token: string | null }> = [];
    const phone = new NativePhone({
      dbPath: path.join(dir, "none.db"),
      baseUrl: "http://h",
      tokenPath: path.join(dir, "token"),
      models: () => [],
      fetch: (async (url: string, init: RequestInit) => {
        seen.push({ url, token: (init.headers as Record<string, string>)["x-squeak-token"] ?? null });
        return new Response(
          JSON.stringify({
            requests: [
              { id: "old", kind: "tool" },
              { id: "new", kind: "plan" },
            ],
          }),
          {
            status: 200,
          },
        );
      }) as unknown as typeof fetch,
    });
    expect(await phone.currentRequest("n1")).toMatchObject({ id: "new", kind: "plan" });
    expect(seen).toEqual([{ url: "http://h/native/sessions/n1/requests", token: "tok" }]);
    expect(phone.projects()).toEqual([]);
  });

  it("draws the host's directory as it comes: rows only, no keys, null when the host is down or old", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-phone-"));
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, "token"), "tok\n");
    const directory = {
      schema: 1,
      ponds: [
        {
          id: "proj-shop",
          kind: "project",
          name: "Shop",
          projectId: "proj-shop",
          pondId: "rec-1",
          shared: true,
          members: [{ name: "Asha", online: true }],
          hidden: true,
          colour: "teal",
          labels: ["x"],
          streams: [{ id: "w3", name: "Cart", branch: "cart" }],
          archivedStreams: 1,
          counts: { threads: 0, needsYou: 0, working: 0 },
          folder: "/p/shop",
        },
        {
          id: "rec-j",
          kind: "joined",
          name: "Theirs",
          pondId: "rec-j",
          shared: false,
          members: [],
          streams: [],
          counts: { threads: 0, needsYou: 0, working: 0 },
        },
      ],
      order: { mode: "newest", ids: [] },
      threads: {},
      other: [],
    };
    const make = (down: boolean, body: unknown = directory) =>
      new NativePhone({
        dbPath: path.join(dir, "none.db"),
        baseUrl: "http://h",
        tokenPath: path.join(dir, "token"),
        models: () => [],
        fetch: (async () => {
          if (down) throw new TypeError("refused");
          return new Response(JSON.stringify(body), { status: 200 });
        }) as unknown as typeof fetch,
      });
    const ponds = (await make(false).ponds())!;
    expect(ponds.map((p) => [p.id, p.kind, p.projectId, p.pondId])).toEqual([
      ["proj-shop", "project", "proj-shop", "rec-1"],
      ["rec-j", "joined", undefined, "rec-j"],
    ]);
    expect(ponds[0]).toMatchObject({
      shared: true,
      hidden: true,
      colour: "teal",
      labels: ["x"],
      archivedStreams: 1,
      folder: "/p/shop",
      streams: [{ id: "w3", name: "Cart", branch: "cart" }],
    });
    expect(await make(true).ponds()).toBeNull();
    expect(await make(false, { error: "not found" }).ponds()).toBeNull();
  });

  it("lists other members' threads with the powered-by mark and says why messaging is off", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-phone-"));
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, "token"), "tok\n");
    const view = (me: Record<string, unknown>) => ({
      me,
      threads: [
        { id: "mine", starter: "me", title: "Mine", mode: "own", updatedAt: 5 },
        { id: "p", starter: "x", private: true, title: "Private", updatedAt: 5 },
        {
          id: "o",
          starter: "x",
          starterName: "Aarav",
          nestName: "Aarav-mac",
          mode: "own",
          title: "Add tests",
          state: "working",
          updatedAt: 1_700_000_000_000,
          locked: true,
        },
        { id: "s", starter: "y", starterName: "Vera", mode: "shared", title: "Shared", updatedAt: 1_600_000_000_000 },
      ],
    });
    const make = (me: Record<string, unknown>) =>
      new NativePhone({
        dbPath: path.join(dir, "none.db"),
        baseUrl: "http://h",
        tokenPath: path.join(dir, "token"),
        models: () => [],
        fetch: (async () => new Response(JSON.stringify(view(me)), { status: 200 })) as unknown as typeof fetch,
      });
    const open = await make({ id: "me", role: "member", can: { "message-duck": true } }).pondFlock("a");
    expect(open?.canMessage).toBe(true);
    expect(open?.threads.map((x) => x.id)).toEqual(["o", "s"]);
    expect(open?.threads[0]).toMatchObject({
      by: "Aarav",
      mode: "own",
      poweredBy: "Powered by Aarav-mac · Flotilla",
      locked: true,
    });
    expect(open?.threads[1]?.poweredBy).toBeUndefined();
    // An older host sends no `can`: the role alone decides (a Viewer watches).
    expect((await make({ id: "me", role: "member" }).pondFlock("a"))?.canMessage).toBe(true);
    expect(await make({ id: "me", role: "viewer" }).pondFlock("a")).toMatchObject({
      canMessage: false,
      reason: "You can watch this pond",
    });
    // The host's Pond policy answers (me.can), whatever the role: its sentence is the reason, true opens it.
    const room = await make({
      id: "me",
      role: "member",
      can: { "message-duck": "Ducks answer in the Room here: say it there and the right one picks it up." },
    }).pondFlock("a");
    expect(room).toMatchObject({
      canMessage: false,
      reason: "Ducks answer in the Room here: say it there and the right one picks it up.",
    });
    const direct = await make({
      id: "me",
      role: "member",
      can: { "message-duck": true },
    }).pondFlock("a");
    expect(direct?.canMessage).toBe(true);
  });

  it("canMessage comes from me.can alone: the same answer for every role under every policy, with no me.caps", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-phone-"));
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, "token"), "tok\n");
    for (const role of ["owner", "member", "viewer"] as const) {
      for (const reachDucks of REACH_DUCKS) {
        for (const startDucks of START_DUCKS) {
          const can = standingOf({ role, memberId: "me", policy: { reachDucks, startDucks } }).canAll();
          const me = { id: "me", role, can };
          const phone = new NativePhone({
            dbPath: path.join(dir, "none.db"),
            baseUrl: "http://h",
            tokenPath: path.join(dir, "token"),
            models: () => [],
            fetch: (async () =>
              new Response(JSON.stringify({ me, threads: [] }), { status: 200 })) as unknown as typeof fetch,
          });
          const flock = await phone.pondFlock("a");
          // What the phone said before: an Owner always, a Member only when the policy lets them reach a Duck, a Viewer never.
          const expected = role === "owner" || (role === "member" && reachDucks === "direct");
          expect(flock?.canMessage, `${role} ${reachDucks}/${startDucks}`).toBe(expected);
          expect(flock?.reason === undefined).toBe(expected);
        }
      }
    }
  });

  it("reads the order and a pond's page from the host's own routes, and writes through them", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-phone-"));
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, "token"), "tok\n");
    const sent: Array<[string, string, unknown]> = [];
    const phone = new NativePhone({
      dbPath: path.join(dir, "none.db"),
      baseUrl: "http://h",
      tokenPath: path.join(dir, "token"),
      models: () => [],
      fetch: (async (url: string, init?: RequestInit) => {
        const route = url.replace("http://h", "");
        sent.push([init?.method ?? "GET", route, init?.body ? JSON.parse(String(init.body)) : undefined]);
        const bodies: Record<string, unknown> = {
          "/native/pond-order": { mode: "recent", order: ["proj"] },
          "/native/ponds/a": {
            ripples: [
              { text: "started", at: 1_700_000_000_000, actorName: "Asha" },
              { text: "joined", at: 1_700_000_100_000 },
            ],
          },
        };
        return new Response(JSON.stringify(bodies[route] ?? {}), { status: 200 });
      }) as unknown as typeof fetch,
    });
    expect(await phone.pondOrder()).toEqual({ mode: "newest", ids: ["proj"] });
    const detail = await phone.pondDetail("a");
    expect(detail).toEqual({
      id: "a",
      ripples: [
        { text: "joined", at: new Date(1_700_000_100_000).toISOString() },
        { text: "started", at: new Date(1_700_000_000_000).toISOString(), who: "Asha" },
      ],
    });
    sent.length = 0;
    await phone.setPondHidden("proj", false);
    await phone.setPondOrder({ ids: ["proj"] });
    await phone.setPondOrder({ mode: "newest" });
    expect(sent).toEqual([
      ["PATCH", "/native/projects/proj/prefs", { hidden: false }],
      ["PUT", "/native/pond-order", { mode: "manual", order: ["proj"] }],
      ["PUT", "/native/pond-order", { mode: "recent" }],
    ]);
  });
});

describe("NativePhone project icons", () => {
  const make = (projects: unknown[], opts: { down?: boolean; shrink?: (b: Buffer) => Promise<Buffer | null> } = {}) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-phone-"));
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, "token"), "tok\n");
    const calls: string[] = [];
    const phone = new NativePhone({
      dbPath: path.join(dir, "none.db"),
      baseUrl: "http://h",
      tokenPath: path.join(dir, "token"),
      models: () => [],
      shrink: opts.shrink ?? (async (b) => b),
      fetch: (async (url: string) => {
        calls.push(url);
        if (opts.down) throw new TypeError("refused");
        if (url.endsWith("/icon")) return new Response(Buffer.from("png-" + url), { status: 200 });
        return new Response(JSON.stringify({ projects }), { status: 200 });
      }) as unknown as typeof fetch,
    });
    return { phone, calls };
  };
  const proj = (id: string, name: string, at = 1) => ({
    id,
    name,
    iconUrl: `/native/projects/${id}/icon`,
    iconUpdatedAt: at,
  });

  it("keys each icon by name and by id, skips projects without one, and caches by mtime", async () => {
    const { phone, calls } = make([proj("p1", "Shop"), { id: "p2", name: "Blog" }]);
    const icons = await phone.projectIcons();
    const b64 = Buffer.from("png-http://h/native/projects/p1/icon").toString("base64");
    expect(icons).toEqual({ p1: b64, Shop: b64 });
    await phone.projectIcons();
    expect(calls.filter((c) => c.endsWith("/icon"))).toHaveLength(1);
  });
});

describe("NativePhone Room routes", () => {
  const make = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-phone-"));
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, "token"), "tok\n");
    const calls: Array<[string, string, unknown]> = [];
    const phone = new NativePhone({
      dbPath: path.join(dir, "none.db"),
      baseUrl: "http://h",
      tokenPath: path.join(dir, "token"),
      models: () => [],
      fetch: (async (url: string, init?: RequestInit) => {
        const u = String(url).replace("http://h", "");
        calls.push([init?.method ?? "GET", u, init?.body ? JSON.parse(String(init.body)) : undefined]);
        if (u.startsWith("/native/ponds/pp") && !u.includes("/room"))
          return new Response(JSON.stringify({ me: { id: "m2" } }), { status: 200 });
        return new Response(JSON.stringify({ posts: [], line: "waits" }), { status: 200 });
      }) as unknown as typeof fetch,
    });
    return { phone, calls };
  };
  const mine: PhonePond = { id: "proj-1", name: "n", shared: false, members: [], kind: "project", projectId: "proj-1" };
  const theirs: PhonePond = {
    id: "pp",
    name: "n",
    shared: true,
    members: [],
    kind: "joined",
    pondId: "pp",
    access: "remote",
  };

  it("an Owner's pond uses the project's routes for reading, posting, making and dropping", async () => {
    const { phone, calls } = make();
    expect(await phone.roomPage(mine)).toMatchObject({ member: false });
    await phone.roomPost(mine, "hi");
    await phone.roomMakeTask(mine, "p1");
    await phone.roomDropTask(mine, "task:1");
    expect(calls).toEqual([
      ["GET", "/native/projects/proj-1/room?limit=100", undefined],
      ["POST", "/native/projects/proj-1/room", { text: "hi" }],
      ["POST", "/native/projects/proj-1/room/tasks", { messageId: "p1" }],
      ["POST", "/native/projects/proj-1/room/tasks/task%3A1", { action: "drop" }],
    ]);
  });

  it("a Member's pond reads the pond's route with their member id, queues a post, and cannot make or drop", async () => {
    const { phone, calls } = make();
    expect(await phone.roomPage(theirs)).toMatchObject({ member: true, selfId: "m2" });
    expect(await phone.roomPost(theirs, "hi")).toEqual({ line: "waits" });
    await expect(phone.roomMakeTask(theirs, "p1")).rejects.toThrow();
    await expect(phone.roomDropTask(theirs, "t")).rejects.toThrow();
    expect(calls.map((c) => c[1])).toEqual([
      "/native/ponds/pp/room?limit=100",
      "/native/ponds/pp",
      "/native/ponds/pp/room",
    ]);
  });
});

describe("NativePhone history and queue", () => {
  function histSetup(fetchImpl?: typeof fetch) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-phone-hist-"));
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, "token"), "tok\n");
    const dbPath = path.join(dir, "native.db");
    const store = new NativeStore(dbPath);
    const session = store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default" });
    const phone = new NativePhone({
      dbPath,
      baseUrl: "http://h",
      tokenPath: path.join(dir, "token"),
      models: () => [],
      ...(fetchImpl ? { fetch: fetchImpl } : {}),
    });
    return { store, session, phone };
  }

  describe("NativePhone.history", () => {
    it("returns the person's prompts and the agent's words in order, skipping tool rows", () => {
      const { store, session, phone } = histSetup();
      store.appendMessage(session.id, "user", "user/text", { text: "first prompt" });
      store.appendMessage(session.id, "agent", "assistant", {
        message: { content: [{ type: "text", text: "first answer" }] },
      });
      store.appendMessage(session.id, "agent", "assistant", {
        message: { content: [{ type: "tool_use", name: "Bash", input: {} }] },
      });
      store.appendMessage(session.id, "user", "user/text", { text: "second prompt with /tmp/pic.png" });
      store.appendMessage(session.id, "agent", "item/agentMessage", { text: "second answer" });
      const page = phone.history(session.id, 50);
      expect(page.messages.map((m) => [m.role, m.text])).toEqual([
        ["user", "first prompt"],
        ["assistant", "first answer"],
        ["user", "second prompt with /tmp/pic.png"],
        ["assistant", "second answer"],
      ]);
      expect(page.messages.every((m) => /^\d+$/.test(m.cursor ?? ""))).toBe(true);
      expect(page.complete).toBe(true);
      expect(page.nextBefore).toBeNull();
    });

    it("pages backward by cursor with the oldest cursor as the next before", () => {
      const { store, session, phone } = histSetup();
      for (let i = 1; i <= 5; i++) store.appendMessage(session.id, "user", "user/text", { text: `p${i}` });
      const newest = phone.history(session.id, 2);
      expect(newest.messages.map((m) => m.text)).toEqual(["p4", "p5"]);
      expect(newest.complete).toBe(false);
      const older = phone.history(session.id, 2, Number(newest.nextBefore));
      expect(older.messages.map((m) => m.text)).toEqual(["p2", "p3"]);
      const oldest = phone.history(session.id, 2, Number(older.nextBefore));
      expect(oldest.messages.map((m) => m.text)).toEqual(["p1"]);
      expect(oldest.nextBefore).toBeNull();
    });
  });

  describe("NativePhone.queue", () => {
    it("lists the host's pending items in order with their author, and null when the host cannot say", async () => {
      const { phone } = histSetup(
        (async () =>
          new Response(
            JSON.stringify({
              pending: [
                { id: "a", text: "one", state: "queued", createdAt: "1" },
                { id: "b", text: "two", state: "steering", createdAt: "2", author: { id: "u", name: "Ada" } },
              ],
            }),
            { status: 200 },
          )) as unknown as typeof fetch,
      );
      expect(await phone.queue("s")).toEqual([
        { id: "a", text: "one", mode: "queue", position: 1 },
        { id: "b", text: "two", mode: "steer", position: 2, author: "Ada" },
      ]);
      const down = histSetup((async () => {
        throw new Error("down");
      }) as unknown as typeof fetch).phone;
      expect(await down.queue("s")).toBeNull();
    });
  });
});

describe("a phone image stays inside the workspace", () => {
  function workspace() {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "phone-image-")));
    dirs.push(root);
    const ws = path.join(root, "ws");
    fs.mkdirSync(path.join(ws, ".context"), { recursive: true });
    fs.writeFileSync(path.join(ws, ".context", "shot.png"), "png-bytes");
    fs.writeFileSync(path.join(root, "secret.png"), "outside");
    return { root, ws };
  }

  /** Stands in for sips: "shrinks" by copying, so the test sees what would be sent. */
  const copy = async (input: string, output: string) => fs.copyFileSync(input, output);

  describe("readPhoneImage", () => {
    it("sends an image inside the chat's workspace, shrunk to a JPEG", async () => {
      const { ws } = workspace();
      const result = await readPhoneImage(path.join(ws, ".context", "shot.png"), ws, { shrink: copy });
      expect(result).toEqual({
        ok: true,
        image: { mime: "image/jpeg", data: Buffer.from("png-bytes").toString("base64") },
      });
      expect(await readPhoneImage(".context/shot.png", ws, { shrink: copy })).toMatchObject({ ok: true });
    });

    it("refuses anything outside the workspace, by path or through a symlink", async () => {
      const { root, ws } = workspace();
      expect(await readPhoneImage(path.join(root, "secret.png"), ws, { shrink: copy })).toMatchObject({
        ok: false,
        reason: /inside the chat's own workspace/,
      });
      expect(await readPhoneImage("../secret.png", ws, { shrink: copy })).toMatchObject({ ok: false });
      fs.symlinkSync(path.join(root, "secret.png"), path.join(ws, "link.png"));
      expect(await readPhoneImage(path.join(ws, "link.png"), ws, { shrink: copy })).toMatchObject({
        ok: false,
        reason: /inside the chat's own workspace/,
      });
    });
  });
});
