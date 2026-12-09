// The Swift side decodes macos/Tests/SqueakMacCoreTests/Fixtures/work-state/*.json (WorkViews, AttentionModels, QuickSend decoders),
// so the files are written by the real WorkState, the real Attention and the real quick-send routes, never by hand.
// `UPDATE_FIXTURES=1 npx vitest run src/native/work-state/mac-fixtures.test.ts` rewrites them; otherwise they must match.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { composeForTest } from "../../test-support/compose.js";
import { createAttention, type Arrival, type MarkerPort, type Scope } from "../attention.js";
import { createWorkState, memoryWorkStore, type WorkFact } from "./index.js";

const DIR = path.join(process.cwd(), "macos/Tests/SqueakMacCoreTests/Fixtures/work-state");
const POND = "pond-1";
const OWNER = { id: "owner", name: "Owner" };

function check(name: string, value: unknown): void {
  const file = path.join(DIR, name);
  const text = `${JSON.stringify(value, null, 2)}\n`;
  if (process.env.UPDATE_FIXTURES === "1") {
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(file, text);
  }
  expect(fs.readFileSync(file, "utf8"), `${name} drifted: rerun with UPDATE_FIXTURES=1`).toBe(text);
}

/** A Pond with one Task in each state the card draws, built only through `apply` (no hand-made views). */
function pond() {
  const ws = createWorkState({
    store: memoryWorkStore({
      ducks: {
        "chat-a": { pond: POND, duckId: "duck-a" },
        "chat-b": { pond: POND, duckId: "duck-b" },
        "chat-c": { pond: POND, duckId: "duck-c" },
        "chat-d": { pond: POND, duckId: "duck-d" },
      },
    }),
  });
  let at = 1_800_000_000_000;
  const seq: Record<string, number> = {};
  const next = (s: string) => (seq[s] = (seq[s] ?? 0) + 1);
  const apply = (f: WorkFact) => ws.apply(f);
  const made = (id: string, text: string) =>
    apply({ t: "task.made", pond: POND, task: id, spec: { text, title: text }, at: (at += 1000) });
  const hand = (task: string, session: string, duckId: string) =>
    apply({
      t: "act",
      task,
      action: "go",
      by: OWNER,
      args: { to: { sessionId: session, duckId, title: "Duck", newThread: false } },
      at: (at += 1000),
    });
  const start = (task: string, session: string, turnId: string) =>
    apply({
      t: "turn.started",
      session,
      seq: next(session),
      turnId,
      origin: { kind: "task", taskId: task },
      text: "go",
      at: (at += 1000),
    });
  return { ws, apply, made, hand, start, next, tick: () => (at += 1000) };
}

describe("the work-state fixtures the Mac decodes", () => {
  it("a Pond's Tasks and Ducks in every state", () => {
    const p = pond();
    // queued
    p.made("t-queued", "Tidy the README");
    // working, with a step and two Ducklings (one running)
    p.made("t-working", "Add the fee table");
    p.hand("t-working", "chat-a", "duck-a");
    p.start("t-working", "chat-a", "u-a");
    p.apply({
      t: "step",
      session: "chat-a",
      seq: p.next("chat-a"),
      turnId: "u-a",
      stepId: "s1",
      kind: "tool",
      label: "Read lib/fees.ts",
      status: "running",
      at: p.tick(),
    });
    p.apply({
      t: "ducklings",
      session: "chat-a",
      items: [
        { id: "d1", name: "Scout", status: "running" },
        { id: "d2", name: "Cartographer", status: "done" },
      ],
      at: p.tick(),
    });
    // routed by the decider
    p.apply({
      t: "routed",
      task: "t-working",
      route: {
        duck: "existing",
        duckId: "duck-a",
        lastWorkedAt: 1_799_900_000_000,
        reason: "worked on the fee table",
        by: "decider",
      },
      at: p.tick(),
    });
    // needs you: a question with options
    p.made("t-ask", "Pick the rounding rule");
    p.hand("t-ask", "chat-b", "duck-b");
    p.start("t-ask", "chat-b", "u-b");
    p.apply({
      t: "request",
      session: "chat-b",
      id: "r1",
      need: {
        kind: "question",
        requestId: "r1",
        text: "Round half up or to even?",
        options: ["Half up", "To even"],
        recommended: 0,
      },
      at: p.tick(),
    });
    // needs you: an approval
    p.made("t-approve", "Publish the appcast");
    p.hand("t-approve", "chat-c", "duck-c");
    p.start("t-approve", "chat-c", "u-c");
    p.apply({
      t: "request",
      session: "chat-c",
      id: "r2",
      need: { kind: "approval", requestId: "r2", command: "gh release create 2.51.0", why: "Create the release" },
      at: p.tick(),
    });
    // done, with an outcome
    p.made("t-done", "Fix the footer");
    p.hand("t-done", "chat-d", "duck-d");
    p.start("t-done", "chat-d", "u-d");
    p.apply({
      t: "turn.ended",
      session: "chat-d",
      seq: p.next("chat-d"),
      turnId: "u-d",
      outcome: "done",
      reply: "Footer fixed. It now stays at the bottom.",
      at: p.tick(),
    });
    p.apply({
      t: "outcome",
      task: "t-done",
      outcome: {
        sentence: "Footer fixed.",
        bullets: ["Sticks to the bottom", "No layout shift"],
        chips: [
          { kind: "file", label: "Footer.swift", ref: "Footer.swift" },
          { kind: "pr", label: "PR #214" },
        ],
      },
      at: p.tick(),
    });
    // dropped
    p.made("t-dropped", "Rename everything");
    p.apply({ t: "act", task: "t-dropped", action: "drop", by: OWNER, at: p.tick() });

    const read = p.ws.read({ pond: POND });
    const byId = Object.fromEntries(read.tasks.map((t) => [t.id, t]));
    expect(byId["t-queued"]!.status.k).toBe("queued");
    expect(byId["t-working"]!.status).toMatchObject({ k: "working", ducklings: [{}, {}] });
    expect(byId["t-ask"]!.status).toMatchObject({ k: "needsYou", need: { kind: "question" } });
    expect(byId["t-approve"]!.status).toMatchObject({ k: "needsYou", need: { kind: "approval" } });
    expect(byId["t-done"]!.status).toMatchObject({
      k: "done",
      outcome: { bullets: ["Sticks to the bottom", "No layout shift"] },
    });
    expect(byId["t-dropped"]!.status.k).toBe("dropped");
    check("pond-work.json", {
      tasks: [...read.tasks].sort((a, b) => a.id.localeCompare(b.id)),
      ducks: [...read.ducks].sort((a, b) => a.id.localeCompare(b.id)),
      // The frames as the stream writes them: `{ kind, id, view }`.
      frames: [
        { kind: "task", id: "t-working", view: byId["t-working"] },
        { kind: "duck", id: "duck-a", view: read.ducks.find((d) => d.id === "duck-a") },
      ],
    });
  });

  it("Attention's views, the page, the unread route, the screen reply and a frame", () => {
    const work = createWorkState({ store: memoryWorkStore({ ducks: { "chat-1": { pond: POND, duckId: "duck-1" } } }) });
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
        markers.set(scope, { readUpTo: seq, notifiedUpTo: markers.get(scope)?.notifiedUpTo ?? null });
      },
    };
    const feed = new Map<Scope, Arrival[]>();
    const attention = createAttention({
      markers: port,
      work,
      latest: (scope) => Math.max(0, ...(feed.get(scope) ?? []).map((a) => a.seq)),
      history: (scope, after) => (feed.get(scope) ?? []).filter((a) => a.seq > after && (a.counts || a.mentionsOwner)),
      duckOfChat: (sessionId) => (sessionId === "chat-1" ? "duck-1" : null),
      now: () => 1_800_000_000_000,
    });
    const P: Scope = `pond:${POND}`;
    const T: Scope = "thread:duck-1";
    const C: Scope = "chat:chat-1";
    let n = 0;
    const arrive = (scope: Scope, o: Partial<Arrival> = {}) => {
      const a: Arrival = { scope, seq: ++n, counts: true, mentionsOwner: false, ...o };
      feed.set(scope, [...(feed.get(scope) ?? []), a]);
      attention.apply({ t: "arrived", ...a });
    };
    attention.read([P, T, C]); // first touch: starts read
    arrive(P);
    arrive(P, { mentionsOwner: true, mention: { id: "m1", author: "Asha", text: "@Owner can you look?" } });
    arrive(T);
    attention.apply({ t: "screen", conn: "mac-1", shown: [{ scope: P, through: 1, atBottom: false }] });
    const views = attention.read([P, T, C]);
    expect(views[P]).toMatchObject({ unread: 2, mentions: 1, divider: 0, mark: "unread" });
    // A Duck waiting on a decision makes the Pond's mark "waiting".
    work.apply({
      t: "turn.started",
      session: "chat-1",
      seq: 1,
      turnId: "u1",
      origin: { kind: "thread", duckId: "duck-1" },
      text: "go",
      at: 1,
    });
    work.apply({
      t: "request",
      session: "chat-1",
      id: "r1",
      need: { kind: "question", requestId: "r1", text: "Which?", options: ["a", "b"] },
      at: 2,
    });
    const waiting = attention.read([P])[P]!;
    expect(waiting.mark).toBe("waiting");
    const header = attention.header(POND);
    check("attention.json", {
      pond: views[P],
      thread: views[T],
      chat: views[C],
      waitingPond: waiting,
      // `attention` on the Room page, the unread route's entry, the screen route's answer, and the stream's frame.
      page: { pond: views[P], threads: { "duck-1": views[T] }, header },
      unreadRoute: {
        ponds: [
          {
            projectId: POND,
            readUpTo: attention.marker(P).readUpTo,
            notifiedUpTo: attention.marker(P).notifiedUpTo,
            latestSeq: views[P]!.latestSeq,
            unread: views[P]!.unread,
            mentions: views[P]!.mentions,
            mention: attention.pendingMention(P),
            attention: { ...views[P], header },
          },
        ],
      },
      screenReply: { views: { [P]: views[P], [T]: views[T] } },
      frame: { scope: P, ...views[P] },
    });
  });

  const open: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const f of open.splice(0)) await f();
  });

  it("the quick-send routes: mentionables and the Ponds to post in", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mac-fixtures-"));
    const tokenPath = path.join(dir, "hook-token");
    const { store, host, server } = composeForTest({
      dir,
      tokenPath,
      heartbeatMs: 40,
      workspaces: { squeakRoot: path.join(dir, "ws") },
      room: { ownerName: () => "Sam", attachmentsDir: path.join(dir, "attachments") },
    });
    const port = await server.start();
    open.push(async () => {
      await server.stop();
      await host.stop();
    });
    const token = fs.readFileSync(tokenPath, "utf8").trim();
    const get = async (url: string) =>
      (await (
        await fetch(`http://127.0.0.1:${port}${url}`, { headers: { "x-squeak-token": token } })
      ).json()) as unknown;
    const pond = store.createProject({
      name: "app",
      rootPath: path.join(dir, "app"),
      defaultBranch: "main",
      kind: "folder",
    });
    store.createProject({ name: "site", rootPath: path.join(dir, "site"), defaultBranch: "main", kind: "folder" });
    const duck = store.createDuck({ projectId: pond.id, name: "Pip" });
    const mentionables = JSON.stringify(await get(`/native/projects/${pond.id}/mentionables`)).replaceAll(
      duck.id,
      "duck-1",
    );
    const ponds = (await get("/native/quick-send/ponds")) as {
      ponds: { id: string; name: string; lastActiveAt: number }[];
    };
    const stable = {
      ponds: ponds.ponds
        .map((p) => ({ ...p, id: `pond-${p.name}`, lastActiveAt: 1_800_000_000_000 }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
    const parsed = JSON.parse(mentionables) as { ducks: { colourSeed: string }[] };
    parsed.ducks[0]!.colourSeed = "seed-pip";
    check("quick-send.json", { mentionables: parsed, ponds: stable });
    // A Room post carries a screen PNG and a file, and answers with the post id.
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
    const res = await fetch(`http://127.0.0.1:${port}/native/projects/${pond.id}/room`, {
      method: "POST",
      headers: { "x-squeak-token": token, "content-type": "application/json" },
      body: JSON.stringify({
        text: "look at this",
        attachments: [
          { name: "screen.png", data: png },
          { name: "notes.txt", data: Buffer.from("hello").toString("base64") },
        ],
      }),
    });
    expect(res.status).toBe(201);
    const post = ((await res.json()) as { post: { id: string; attachments: { kind: string }[] } }).post;
    expect(typeof post.id).toBe("string");
    expect(post.attachments.map((x) => x.kind).sort()).toEqual(["file", "image"]);
  });
});
