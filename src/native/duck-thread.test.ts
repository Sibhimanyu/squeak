import fs from "node:fs";

import { describe, expect, it } from "vitest";

import { rollup } from "../shared/chat-status.js";
import {
  askOfThreadRequest,
  duckThread,
  quotedMessage,
  type DuckThreadInput,
  type ThreadPost,
  type ThreadRequest,
} from "./duck-thread.js";
import type { TimelineBody, TimelineEvent } from "./timeline.js";

const T0 = Date.parse("2026-12-06T10:00:00.000Z");
const iso = (s: number): string => new Date(T0 + s * 1000).toISOString();

/** Events with gap-free seqs, the way the log numbers them. */
const log = (...bodies: TimelineBody[]): TimelineEvent[] =>
  bodies.map((b, i) => ({ ...b, seq: i + 1 }) as TimelineEvent);

const started = (turnId: string, s: number, extra: Partial<Extract<TimelineBody, { type: "turn.started" }>> = {}) =>
  ({ type: "turn.started", turnId, promptMessageId: `native-${turnId}`, text: "hello", at: iso(s), ...extra }) as const;
const tool = (turnId: string, stepId: string, s: number, type: "step.added" | "step.updated" = "step.added") =>
  ({ type, turnId, stepId, kind: "tool", label: `Read ${stepId}`, status: "done", at: iso(s) }) as const;
const reply = (turnId: string, messageId: string, text: string, s: number) =>
  ({ type: "reply.done", turnId, messageId, text, at: iso(s) }) as const;
const ended = (turnId: string, s: number) => ({ type: "turn.ended", turnId, outcome: "done", at: iso(s) }) as const;

const post = (id: string, over: Partial<ThreadPost> = {}): ThreadPost => ({
  id,
  at: T0,
  authorKind: "person",
  authorName: "Sam",
  text: "a post",
  ...over,
});

const base = (over: Partial<DuckThreadInput> = {}): DuckThreadInput => ({
  events: [],
  requests: [],
  posts: new Map(),
  addressed: [],
  quotes: new Map(),
  ownerName: "Sam",
  duckName: "Maple",
  ...over,
});

const summary = (items: ReturnType<typeof duckThread>) => items.map((i) => `${i.kind}:${i.id}`);

describe("duckThread membership", () => {
  it("lists the owner's message, the Duck's reply and a tool run in order, each with a stable id", () => {
    const input = base({
      events: log(
        started("t1", 0, { text: "fix the bug" }),
        tool("t1", "a", 1),
        tool("t1", "a", 2, "step.updated"),
        tool("t1", "b", 3),
        reply("t1", "native-2", "Fixed it.", 4),
        ended("t1", 5),
      ),
    });
    const items = duckThread(input);
    expect(summary(items)).toEqual(["person:p-t1", "tools:tools-a", "duck:d-native-2"]);
    expect(items[0]).toMatchObject({ author: { kind: "person", name: "Sam" }, text: "fix the bug", at: iso(0) });
    expect(items[1]).toMatchObject({ count: 2, text: "ran 2 tools", author: { kind: "duck", name: "Maple" } });
    expect(items[2]).toMatchObject({ text: "Fixed it.", author: { kind: "duck", name: "Maple" } });
    // Read again with more events: earlier ids are unchanged and the list only grows.
    const more = duckThread({
      ...input,
      events: [...input.events, ...log(started("t2", 9, { text: "thanks" })).map((e) => ({ ...e, seq: 7 }))],
    });
    expect(summary(more).slice(0, 3)).toEqual(summary(items));
    expect(more).toHaveLength(4);
  });

  it("says 'ran 1 tool' for a run of one and splits runs at a reply", () => {
    const items = duckThread(
      base({
        events: log(
          started("t1", 0),
          tool("t1", "a", 1),
          reply("t1", "native-2", "Looking.", 2),
          tool("t1", "b", 3),
          tool("t1", "c", 4),
          tool("t1", "d", 5),
          tool("t1", "e", 6),
        ),
      }),
    );
    const tools = items.filter((i) => i.kind === "tools");
    expect(tools.map((t) => [t.id, t.count, t.text])).toEqual([
      ["tools-a", 1, "ran 1 tool"],
      ["tools-b", 4, "ran 4 tools"],
    ]);
  });

  it("does not turn thinking, notes or the background's own turns into items", () => {
    const items = duckThread(
      base({
        events: log(
          { type: "turn.started", turnId: "a9", promptMessageId: "auto-9", text: "report", auto: true, at: iso(0) },
          {
            type: "step.added",
            turnId: "a9",
            stepId: "th",
            kind: "thinking",
            label: "hmm",
            status: "done",
            at: iso(1),
          },
          ended("a9", 2),
        ),
      }),
    );
    expect(items).toEqual([]);
  });

  it("credits a Member's message to them and an owner's steer in a running turn to the owner", () => {
    const items = duckThread(
      base({
        events: log(
          started("t1", 0, {
            author: { id: "m1", name: "Aarav", initial: "A", kind: "person" },
            text: "hi from Aarav",
          }),
          {
            type: "step.added",
            turnId: "t1",
            stepId: "steer-2",
            kind: "steer",
            label: "also this",
            detail: { text: "also this, in full", messageId: "native-2" },
            status: "done",
            at: iso(2),
          },
        ),
      }),
    );
    expect(items.map((i) => [i.id, i.author.name, i.text])).toEqual([
      ["p-t1", "Aarav", "hi from Aarav"],
      ["p-steer-2", "Sam", "also this, in full"],
    ]);
  });

  it("shows a Room delivery once, as the post's own words, not the wrapped prompt and not as a second person message", () => {
    const events = log(
      started("t1", 1, { text: "[Room] Sam mentioned you:\n@Maple can you check", fromRoom: { postId: "post-1" } }),
      // an edit that re-delivers the same post
      started("t2", 3, {
        text: "[Room] Sam edited a message, now mentioning you:\n@Maple can you check it",
        fromRoom: { postId: "post-1" },
      }),
    );
    const items = duckThread(
      base({ events, posts: new Map([["post-1", post("post-1", { text: "@Maple can you check" })]]) }),
    );
    expect(items.map((i) => [i.kind, i.id, i.text, i.author.name])).toEqual([
      ["room", "room-post-1", "@Maple can you check", "Sam"],
    ]);
  });

  it("falls back to the delivery's inner words when the post is gone, and drops a deleted post", () => {
    const gone = duckThread(
      base({
        events: log(started("t1", 1, { text: "[Room] Sam mentioned you:\nlook here", fromRoom: { postId: "x" } })),
      }),
    );
    expect(gone.map((i) => i.text)).toEqual(["look here"]);
    const deleted = duckThread(
      base({
        events: log(started("t1", 1, { text: "[Room] Sam mentioned you:\nlook here", fromRoom: { postId: "x" } })),
        posts: new Map([["x", post("x", { deleted: true })]]),
      }),
    );
    expect(deleted).toEqual([]);
  });

  it("shows a post addressed to the Duck that never became a turn, once, and not twice when it also did", () => {
    const addressed = [
      post("late", { at: T0 + 2000, text: "when you can", authorKind: "person" }),
      post("seen", { at: T0 + 1000 }),
    ];
    const items = duckThread(
      base({
        addressed,
        events: log(started("t1", 1, { text: "[Room] Sam mentioned you:\na post", fromRoom: { postId: "seen" } })),
        posts: new Map([["seen", post("seen", { text: "a post" })]]),
      }),
    );
    expect(summary(items)).toEqual(["room:room-seen", "room:room-late"]);
  });

  it("puts a quote on the person's message and shows only their own words", () => {
    const quotes = new Map([["n1", { postId: "post-9", text: "Tests are red", author: "Pip", own: "why?" }]]);
    const items = duckThread(
      base({
        events: log(started("t1", 0, { text: "> Tests are red\n> — Pip\n\nwhy?", clientNonce: "n1" })),
        quotes,
      }),
    );
    expect(items[0]).toMatchObject({
      kind: "person",
      text: "why?",
      quote: { postId: "post-9", text: "Tests are red", author: "Pip" },
    });
  });

  it("lists an ask open, then answered in the same place with open: false", () => {
    const question: ThreadRequest = {
      id: "r1",
      kind: "question",
      createdAt: iso(2),
      resolvedAt: null,
      payload: {
        input: {
          questions: [
            { question: "Which database?", options: [{ label: "SQLite (recommended)" }, { label: "Postgres" }] },
          ],
        },
      },
    };
    const open = duckThread(base({ events: log(started("t1", 0)), requests: [question] }));
    expect(open.map((i) => i.id)).toEqual(["p-t1", "ask-r1"]);
    expect(open[1]!.ask).toEqual({
      requestId: "r1",
      kind: "question",
      question: "Which database?",
      format: "choices",
      options: [
        { letter: "A", text: "SQLite", recommended: true },
        { letter: "B", text: "Postgres", recommended: false },
      ],
      recommended: "A",
      open: true,
    });
    const done = duckThread(
      base({
        events: log(started("t1", 0)),
        requests: [
          {
            ...question,
            resolvedAt: iso(3),
            resolution: { decision: "allow", answers: { "Which database?": "Postgres" } },
          },
        ],
      }),
    );
    expect(done.map((i) => i.id)).toEqual(open.map((i) => i.id));
    expect(done[1]!.ask).toMatchObject({ open: false, answer: "Postgres" });
  });

  it("words an approval and answers it through the allow/deny path; a plan is one too", () => {
    const tool_: ThreadRequest = {
      id: "r2",
      kind: "tool",
      createdAt: iso(1),
      resolvedAt: null,
      payload: { toolName: "Bash", input: { command: "rm -rf build" } },
    };
    expect(askOfThreadRequest(tool_)).toMatchObject({
      requestId: "r2",
      kind: "approval",
      question: "Allow: Run rm -rf build?",
      open: true,
      options: [
        { letter: "A", text: "Allow once", decision: "allow" },
        { letter: "B", text: "Decline", decision: "deny" },
      ],
    });
    expect(
      askOfThreadRequest({ ...tool_, kind: "plan", resolvedAt: iso(2), resolution: { decision: "deny" } }),
    ).toMatchObject({
      kind: "plan",
      open: false,
      answer: "Declined",
    });
    expect(askOfThreadRequest({ ...tool_, kind: "question", payload: { input: {} } })).toBeNull();
  });

  it("orders everything by time, whichever source it came from", () => {
    const items = duckThread(
      base({
        events: log(started("t1", 0), reply("t1", "native-2", "On it", 4), started("t2", 10)),
        addressed: [post("p", { at: T0 + 6000 })],
        requests: [
          { id: "r", kind: "tool", createdAt: iso(8), resolvedAt: null, payload: { toolName: "Bash", input: {} } },
        ],
      }),
    );
    expect(summary(items)).toEqual(["person:p-t1", "duck:d-native-2", "room:room-p", "ask:ask-r", "person:p-t2"]);
  });

  it("gives a quote its Markdown for the Duck: the excerpt, who wrote it, then the person's words", () => {
    expect(quotedMessage({ author: "Pip", text: "Tests\nare   red" }, "why?")).toBe("> Tests are red\n> — Pip\n\nwhy?");
  });

  it("marks the Owner's Room post as me whatever its origin, and a Member's as theirs", () => {
    const events = log(
      started("t1", 0, { text: "a", fromRoom: { postId: "from-cliq" } }),
      started("t2", 2, { text: "b", fromRoom: { postId: "from-member" } }),
    );
    const items = duckThread(
      base({
        events,
        posts: new Map([
          ["from-cliq", post("from-cliq", { authorName: "Sibhimanyu V", authorId: "owner" })],
          ["from-member", post("from-member", { authorName: "Aarav", authorId: "m1" })],
        ]),
      }),
    );
    expect(items[0]!.author).toEqual({ kind: "person", name: "Sibhimanyu V", me: true });
    expect(items[1]!.author).toEqual({ kind: "person", name: "Aarav" });
  });

  // The Mac decodes this very file (macos DuckThreadFixtureTests): every kind the thread has, as the route sends it.
  it("matches the fixture the Mac's decoder reads", () => {
    const events = log(
      started("t1", 0, { text: "fix the bug" }),
      tool("t1", "a", 1),
      tool("t1", "b", 2),
      reply("t1", "native-2", "Fixed it. Which database?", 3),
      ended("t1", 4),
      started("t2", 6, { text: "> Tests are red\n> — Pip\n\nwhy?", clientNonce: "n1" }),
      started("t3", 8, { text: "[Room] Pip mentioned you:\n@Maple status?", fromRoom: { postId: "post-2" } }),
    );
    const items = duckThread(
      base({
        events,
        posts: new Map([["post-2", post("post-2", { authorName: "Pip", authorId: "m2", text: "@Maple status?" })]]),
        quotes: new Map([["n1", { postId: "post-9", text: "Tests are red", author: "Pip", own: "why?" }]]),
        requests: [
          {
            id: "r1",
            kind: "question",
            createdAt: iso(3.5),
            resolvedAt: iso(5),
            resolution: { decision: "allow", answers: { "Which database?": "SQLite" } },
            payload: {
              input: {
                questions: [
                  { question: "Which database?", options: [{ label: "SQLite (recommended)" }, { label: "Postgres" }] },
                ],
              },
            },
          },
          {
            id: "r2",
            kind: "tool",
            createdAt: iso(9),
            resolvedAt: null,
            payload: { toolName: "Bash", input: { command: "npm test" } },
          },
        ],
      }),
    );
    const body = {
      sessionId: "s-1",
      duckName: "Maple",
      chatStatus: rollup([]),
      items,
      latestSeq: events.length,
    };
    const file = new URL("./fixtures/duck-thread.json", import.meta.url);
    const text = JSON.stringify(body, null, 2) + "\n";
    if (process.env.UPDATE_FIXTURES === "1") fs.writeFileSync(file, text);
    expect(fs.readFileSync(file, "utf8"), "fixture drifted: rerun with UPDATE_FIXTURES=1").toBe(text);
    expect(items.map((i) => i.kind)).toEqual(["person", "tools", "duck", "ask", "person", "room", "ask"]);
  });
});
