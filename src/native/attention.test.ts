import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { composeForTest } from "../test-support/compose.js";
import {
  createAttention,
  type Arrival,
  type Attention,
  type AttentionEvent,
  type AttentionView,
  type MarkerPort,
  type Scope,
} from "./attention.js";
import {} from "./store.js";
import { createWorkState, memoryWorkStore } from "./work-state/index.js";

// Attention's rules (work-state design 4), each through `apply` / `read` / `watch` only: literal events in, views out.
// WorkState is the real one over its memory store; the marker table and the feeds are in-memory ports.

const POND = "pond-1";
const P: Scope = `pond:${POND}`;
const T: Scope = "thread:duck-1";
const S = "chat-1";

function rig(opts: { now?: () => number } = {}) {
  const work = createWorkState({
    store: memoryWorkStore({
      ducks: { [S]: { pond: POND, duckId: "duck-1" }, "chat-2": { pond: POND, duckId: "duck-2" } },
    }),
  });
  const markers = new Map<Scope, { readUpTo: number | null; notifiedUpTo: number | null }>();
  const port: MarkerPort = {
    get: (scope) => markers.get(scope) ?? null,
    advance(scope, kind, seq) {
      const m = markers.get(scope) ?? { readUpTo: null, notifiedUpTo: null };
      const key = kind === "read" ? "readUpTo" : "notifiedUpTo";
      m[key] = Math.max(m[key] ?? -1, seq);
      markers.set(scope, m);
      return m[key]!;
    },
    rewind(scope, seq) {
      const m = markers.get(scope) ?? { readUpTo: null, notifiedUpTo: null };
      m.readUpTo = seq;
      markers.set(scope, m);
    },
  };
  // What the feeds hold (a restart rebuilds from this).
  const feed = new Map<Scope, Arrival[]>();
  const make = (): Attention =>
    createAttention({
      markers: port,
      work,
      latest: (scope) => Math.max(0, ...(feed.get(scope) ?? []).map((a) => a.seq)),
      history: (scope, after) => (feed.get(scope) ?? []).filter((a) => a.seq > after && (a.counts || a.mentionsOwner)),
      duckOfChat: (sessionId) => (sessionId === S ? "duck-1" : null),
      ...opts,
    });
  const attention = make();
  let seq = 0;
  const arrive = (scope: Scope, o: Partial<Arrival> = {}, a: Attention = attention): Arrival => {
    const arrival: Arrival = { scope, seq: ++seq, counts: true, mentionsOwner: false, ...o };
    feed.set(scope, [...(feed.get(scope) ?? []), arrival]);
    a.apply({ t: "arrived", ...arrival });
    return arrival;
  };
  const seqs: Record<string, number> = {};
  let at = 0;
  const f = {
    ask: (session = S) =>
      work.apply({
        t: "request",
        session,
        id: "r1",
        need: { kind: "question", requestId: "r1", text: "Which?", options: ["a", "b"] },
        at: ++at,
      }),
    clearAsk: (session = S) => work.apply({ t: "request", session, id: "r1", need: null, at: ++at }),
    work: (session = S, turnId = "u1") =>
      work.apply({
        t: "turn.started",
        session,
        seq: (seqs[session] = (seqs[session] ?? 0) + 1),
        turnId,
        origin: { kind: "thread", duckId: "duck-1" },
        text: "go",
        at: ++at,
      }),
  };
  const view = (scope: Scope, a: Attention = attention): AttentionView => a.read([scope])[scope]!;
  return { attention, make, arrive, f, view, work, markers, feed };
}

const show = (conn: string, scope: Scope, through: number, atBottom = true): AttentionEvent => ({
  t: "screen",
  conn,
  shown: [{ scope, through, atBottom }],
});

describe("on screen means read", () => {
  it("a screen report at the bottom moves readUpTo to through at once", () => {
    const { attention, arrive, view } = rig();
    view(P); // first-ever: starts read
    arrive(P);
    const b = arrive(P);
    expect(view(P)).toMatchObject({ unread: 2, mark: "unread" });
    attention.apply(show("mac", P, b.seq));
    expect(view(P)).toMatchObject({ readUpTo: b.seq, unread: 0, mark: null });
  });

  it("an arrival into a scope shown at the bottom is read on arrival: no unread, no divider", () => {
    const { attention, arrive, view } = rig();
    view(P);
    attention.apply(show("mac", P, 0));
    const a = arrive(P);
    expect(view(P)).toMatchObject({ readUpTo: a.seq, unread: 0, divider: null, mark: null });
  });
});

describe("the divider marks only arrivals while away", () => {
  it("is fixed on entry, kept while shown (arrivals while scrolled up stay unread), dropped on leave", () => {
    const { attention, arrive, view } = rig();
    view(P);
    const first = arrive(P);
    attention.apply(show("mac", P, first.seq, false)); // came on screen, not at the bottom
    expect(view(P)).toMatchObject({ divider: 0, unread: 1 });
    const second = arrive(P);
    expect(view(P)).toMatchObject({ divider: 0, unread: 2 });
    attention.apply(show("mac", P, second.seq)); // scrolled to the bottom: read, the divider stays
    expect(view(P)).toMatchObject({ divider: 0, unread: 0, readUpTo: second.seq });
    attention.apply({ t: "screen", conn: "mac", shown: [] });
    expect(view(P).divider).toBeNull();
    arrive(P); // while away
    attention.apply(show("mac", P, 99, false));
    expect(view(P)).toMatchObject({ divider: second.seq, unread: 1 });
  });
});

describe("one mark per Pond row", () => {
  it("waiting beats unread beats working beats error, and waiting clears with the Need", () => {
    const { arrive, f, view } = rig();
    view(P);
    f.work();
    expect(view(P).mark).toBe("working");
    arrive(P);
    expect(view(P).mark).toBe("unread");
    f.ask();
    expect(view(P)).toMatchObject({ mark: "waiting", needsYou: 1 });
    f.clearAsk();
    expect(view(P)).toMatchObject({ mark: "unread", needsYou: 0 });
  });

  it("a failed Task shows error only after the boot and is seen once the Pond is on screen at the bottom", () => {
    let t = 1000;
    const { attention, work, view } = rig({ now: () => t });
    view(P);
    t = 2000;
    work.apply({ t: "task.made", pond: POND, task: "t1", spec: { text: "x", title: "x" }, at: 2000 });
    work.apply({ t: "act", task: "t1", action: "drop", by: { id: "owner", name: "Owner" }, at: 2001 });
    expect(view(P).mark).toBeNull(); // dropped is not an error
    // a real failure: handed, then its turn fails
    work.apply({ t: "task.made", pond: POND, task: "t2", spec: { text: "y", title: "y" }, at: 2002 });
    work.apply({
      t: "act",
      task: "t2",
      action: "go",
      by: { id: "owner", name: "Owner" },
      args: { to: { sessionId: S, duckId: "duck-1", title: "Duck", newThread: false } },
      at: 2003,
    });
    work.apply({
      t: "turn.started",
      session: S,
      seq: 1,
      turnId: "u9",
      origin: { kind: "task", taskId: "t2" },
      text: "y",
      at: 2004,
    });
    work.apply({ t: "turn.ended", session: S, seq: 2, turnId: "u9", outcome: "failed", at: 2005 });
    expect(view(P).mark).toBe("error");
    t = 3000;
    attention.apply(show("mac", P, 0));
    expect(view(P).mark).toBeNull();
  });

  it("a Task that fails in the same millisecond the Pond was seen still shows error (the clock does not decide)", () => {
    const t = 5000; // frozen: the look and the failure share one tick
    const { attention, work, view } = rig({ now: () => t });
    view(P);
    attention.apply(show("mac", P, 0));
    work.apply({ t: "task.made", pond: POND, task: "t3", spec: { text: "z", title: "z" }, at: t });
    work.apply({
      t: "act",
      task: "t3",
      action: "go",
      by: { id: "owner", name: "Owner" },
      args: { to: { sessionId: S, duckId: "duck-1", title: "Duck", newThread: false } },
      at: t,
    });
    work.apply({
      t: "turn.started",
      session: S,
      seq: 1,
      turnId: "u1",
      origin: { kind: "task", taskId: "t3" },
      text: "z",
      at: t,
    });
    work.apply({ t: "turn.ended", session: S, seq: 2, turnId: "u1", outcome: "failed", at: t });
    expect(view(P).mark).toBe("error");
    attention.apply(show("mac", P, 0));
    expect(view(P).mark).toBeNull();
  });
});

describe("threads count in their own scope", () => {
  it("a thread reply has its own readUpTo and unread, and the Pond's count is untouched", () => {
    const { attention, arrive, view } = rig();
    view(P);
    view(T);
    const reply = arrive(T);
    expect(view(T)).toMatchObject({ unread: 1, mark: "unread" });
    expect(view(P)).toMatchObject({ unread: 0 });
    attention.apply(show("mac", T, reply.seq));
    expect(view(T)).toMatchObject({ unread: 0, readUpTo: reply.seq });
  });

  it("a thread's mark carries its Duck's Need and working state", () => {
    const { f, view } = rig();
    view(T);
    f.work();
    expect(view(T).mark).toBe("working");
    f.ask();
    expect(view(T)).toMatchObject({ mark: "waiting", needsYou: 1 });
  });
});

describe("screen state is per connection", () => {
  it("closing a connection leaves nothing on screen: the next arrival is unread", () => {
    const { attention, arrive, view } = rig();
    view(P);
    attention.apply(show("mac", P, 0));
    attention.apply({ t: "closed", conn: "mac" });
    arrive(P);
    expect(view(P).unread).toBe(1);
  });

  it("another connection still showing the scope keeps it read; the stream's last release clears it", () => {
    const { attention, arrive, view } = rig();
    view(P);
    const releaseA = attention.connect("mac");
    const releaseB = attention.connect("mac"); // two streams, one connection
    attention.apply(show("mac", P, 0));
    attention.apply(show("other", P, 0));
    attention.apply({ t: "closed", conn: "other" });
    arrive(P);
    expect(view(P).unread).toBe(0);
    releaseA();
    arrive(P);
    expect(view(P).unread).toBe(0); // one stream still open
    releaseB();
    arrive(P);
    expect(view(P).unread).toBe(1);
  });
});

describe("a first-ever scope starts read", () => {
  it("a restart rebuilds unread from the markers and history", () => {
    const { attention, arrive, make, view } = rig();
    view(P);
    arrive(P);
    arrive(P);
    attention.apply(show("mac", P, 1));
    const reborn = make();
    expect(view(P, reborn)).toMatchObject({ readUpTo: 1, unread: 1, latestSeq: 2 });
  });
});

describe("a mention notifies once", () => {
  it("is pending after the marker, notified moves it off, read hides it", () => {
    const { attention, arrive, view } = rig();
    view(P);
    const m = arrive(P, { mentionsOwner: true, mention: { id: "p1", author: "Asha", text: "hey @sam" } });
    expect(view(P)).toMatchObject({ mentions: 1 });
    expect(attention.pendingMention(P)).toMatchObject({ seq: m.seq, id: "p1", author: "Asha" });
    expect(attention.notified(P, m.seq)).toBe(m.seq);
    expect(attention.pendingMention(P)).toBeNull();
    expect(view(P).mentions).toBe(1);
    const n = arrive(P, { mentionsOwner: true, mention: { id: "p2", author: "Asha", text: "again" } });
    attention.apply(show("mac", P, n.seq));
    expect(attention.pendingMention(P)).toBeNull();
    expect(view(P).mentions).toBe(0);
  });
});

describe("watch", () => {
  it("sends a scope's view when it changes, once per change, and on a WorkState change", () => {
    const { attention, arrive, f, view } = rig();
    view(P);
    view(T);
    const seen: Array<[Scope, AttentionView]> = [];
    const off = attention.watch((s, v) => seen.push([s, v]));
    arrive(P);
    expect(seen.at(-1)).toMatchObject([P, { unread: 1 }]);
    const n = seen.length;
    arrive(P, { counts: false }); // latestSeq moves
    expect(seen.length).toBe(n + 1);
    f.ask();
    expect(seen.some(([s, v]) => s === T && v.mark === "waiting")).toBe(true);
    expect(seen.some(([s, v]) => s === P && v.mark === "waiting")).toBe(true);
    off();
    arrive(P);
    expect(seen.length).toBeGreaterThan(0);
    const after = seen.length;
    arrive(P);
    expect(seen.length).toBe(after);
  });
});

describe("markUnread", () => {
  it("moves readUpTo before the newest counted item, once, and keeps older ones read", () => {
    const { attention, arrive, view } = rig();
    view(P);
    const a = arrive(P);
    const b = arrive(P);
    attention.apply({ t: "screen", conn: "c", shown: [{ scope: P, through: b.seq, atBottom: true }] });
    attention.apply({ t: "closed", conn: "c" });
    expect(view(P)).toMatchObject({ readUpTo: b.seq, unread: 0 });
    const seen: AttentionView[] = [];
    attention.watch((_s, v) => seen.push(v));
    expect(attention.markUnread(P)).toMatchObject({ readUpTo: b.seq - 1, unread: 1, mark: "unread" });
    expect(seen.at(-1)).toMatchObject({ unread: 1 });
    expect(attention.markUnread(P)).toMatchObject({ readUpTo: b.seq - 1, unread: 1 });
    expect(a.seq).toBeLessThan(b.seq);
  });
});

describe("PUT /native/attention/screen", () => {
  it("is token-gated, wants a connection id, and its stream closing clears the screen", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "attention-srv-"));
    const tokenPath = path.join(dir, "hook-token");
    const { store, host, room, attention, server } = composeForTest({
      dir,
      tokenPath,
      workspaces: { squeakRoot: path.join(dir, "ws") },
    });
    const port = await server.start();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "attention-pond-"));
    const project = store.createProject({ name: "Shop", rootPath: root, defaultBranch: "main", kind: "folder" });
    const scope = `pond:${project.id}` as const;
    const token = fs.readFileSync(tokenPath, "utf8").trim();
    const put = (body: unknown, headers: Record<string, string> = {}, auth = true) =>
      fetch(`http://127.0.0.1:${port}/native/attention/screen`, {
        method: "PUT",
        headers: { ...(auth ? { "x-squeak-token": token } : {}), "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      });
    const say = () =>
      room.post({
        projectId: project.id,
        author: { kind: "person", id: "u", name: "Asha" },
        kind: "message",
        text: "hi",
      });
    const ac = new AbortController();
    try {
      expect((await put({ shown: [] }, { "x-squeak-conn": "m" }, false)).status).toBe(401);
      expect((await put({ shown: [] })).status).toBe(400);
      expect(
        (await put({ shown: [{ scope: "nope", through: 1, atBottom: true }] }, { "x-squeak-conn": "m" })).status,
      ).toBe(400);
      const first = say();
      attention.read([scope]);
      const stream = await fetch(`http://127.0.0.1:${port}/native/projects/${project.id}/room/stream`, {
        headers: { "x-squeak-token": token, "x-squeak-conn": "m" },
        signal: ac.signal,
      });
      expect(stream.status).toBe(200);
      const res = await put({ shown: [{ scope, through: first.seq, atBottom: true }] }, { "x-squeak-conn": "m" });
      expect(res.status).toBe(200);
      say();
      expect(attention.read([scope])[scope]!.unread).toBe(0); // on screen at the bottom: read on arrival
      ac.abort();
      // once the server has seen the stream close, a post is no longer read on arrival
      await vi.waitFor(
        () => {
          say();
          expect(attention.read([scope])[scope]!.unread).toBeGreaterThan(0);
        },
        { timeout: 5000, interval: 25 },
      );
    } finally {
      ac.abort();
      await server.stop();
      await host.stop();
    }
  });
});

// The always-on stream's sidebar frames and "Mark as unread" (Mac Core lane gaps): `attention` for a Pond whose Room is not
// open, the `snapshot` frame equal to WorkState's read, and POST /native/attention/unread moving readUpTo back.

async function globalRig() {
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
    const s = await globalRig();
    try {
      expect((await s.open(false)).res.status).toBe(401);
      const ok = await s.open();
      expect(ok.res.status).toBe(200);
      expect(ok.res.headers.get("access-control-allow-origin")).toBeNull();
    } finally {
      await s.stop();
    }
  });

  it("opens with a snapshot equal to what work.read gives, with the Pond's attention views", async () => {
    const s = await globalRig();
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
