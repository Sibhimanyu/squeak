import { describe, expect, it } from "vitest";

import {
  PUSH_KINDS,
  classifyAttentions,
  isActionable,
  isStalled,
  scoreAttention,
  shouldPush,
  sortAttention,
} from "./attention.js";
import { NoticeLog } from "./notice-log.js";
import type { AttentionItem, FleetSession, FleetState } from "./types.js";
import { withHost } from "./host-fixtures.js";

function session(overrides: Partial<FleetSession> = {}): FleetSession {
  return {
    key: "k",
    source: "claude-transcript",
    agent: "claude",
    origin: "terminal",
    sourceId: "s",
    agentSessionId: "s",
    hostSessionId: null,
    cwd: null,
    repoName: null,
    branch: null,
    title: null,
    state: "working",
    detail: null,
    lastActivityAt: "2026-09-20T12:00:00.000Z",
    transcriptPath: null,
    pid: null,
    alive: true,
    stateSource: "transcript",
    contextPercent: null,
    retired: false,
    baseRef: null,
    costUsd: null,
    git: null,
    ...withHost(overrides),
  };
}

describe("classifyAttentions", () => {
  it("an errored chat the person already opened or dismissed asks for nothing", () => {
    expect(classifyAttentions(session({ state: "error" }))).toEqual(["errored"]);
    expect(classifyAttentions(session({ state: "error", errorSeenAt: "2026-11-26T10:00:00Z" }))).toEqual([]);
  });

  it("maps blocked and finished states onto attention kinds", () => {
    const cases: [FleetState, string[]][] = [
      ["awaiting_approval", ["blocked_approval"]],
      ["awaiting_input", ["blocked_question"]],
      ["error", ["errored"]],
      ["finished", ["finished_unreviewed"]],
      ["working", []],
      ["idle", []],
    ];

    for (const [state, expected] of cases) {
      expect(classifyAttentions(session({ state }))).toEqual(expected);
    }
  });

  it("reads a finish that ends on a question as waiting on you, in place of a quiet finish", () => {
    expect(classifyAttentions(session({ state: "finished", asks: "Want me to open a PR?" }))).toEqual([
      "asked_question",
    ]);
    // Only a finish asks: a stale `asks` on a session that moved on counts for nothing.
    expect(classifyAttentions(session({ state: "working", asks: "Want me to open a PR?" }))).toEqual([]);
    expect(classifyAttentions(session({ state: "finished", asks: "Want me to open a PR?", retired: true }))).toEqual(
      [],
    );
  });

  it("reports both reasons when a finished session is also nearly full", () => {
    // A session can want attention for more than one reason at once.
    expect(classifyAttentions(session({ state: "finished", contextPercent: 90 }))).toEqual([
      "finished_unreviewed",
      "context_pressure",
    ]);
  });
});

describe("asked_question", () => {
  const now = Date.parse("2026-09-20T12:00:00.000Z");
  const since = "2026-09-20T11:59:00.000Z";

  it("ranks between a blocked question and everything quieter", () => {
    const score = (kind: Parameters<typeof scoreAttention>[0]["kind"]) =>
      scoreAttention({ kind, since: "2026-09-18T12:00:00.000Z", session: session(), now });
    expect(score("blocked_question")).toBeGreaterThan(score("asked_question"));
    expect(score("asked_question")).toBeGreaterThan(score("stalled"));
    expect(scoreAttention({ kind: "asked_question", since, session: session(), now })).toBeGreaterThan(
      scoreAttention({ kind: "finished_unreviewed", since, session: session(), now }),
    );
  });

  it("pushes for a Conductor chat and for a live terminal agent that can be answered", () => {
    expect(PUSH_KINDS.has("asked_question")).toBe(true);
    expect(shouldPush("asked_question", session({ hostSessionId: "c1" }))).toBe(true);
    expect(shouldPush("asked_question", session({ origin: "terminal", transcriptPath: "/t.jsonl" }))).toBe(true);
  });
});

describe("scoreAttention", () => {
  const now = Date.parse("2026-09-20T12:00:00.000Z");

  it("ranks a blocked session above a finished one no matter how long the finished one waited", () => {
    const blocked = scoreAttention({
      kind: "blocked_approval",
      since: "2026-09-20T11:59:00.000Z",
      session: session(),
      now,
    });
    const finished = scoreAttention({
      kind: "finished_unreviewed",
      // Two days stale, still must not outrank something actually blocking.
      since: "2026-09-18T12:00:00.000Z",
      session: session(),
      now,
    });

    expect(blocked).toBeGreaterThan(finished);
  });

  it("breaks ties toward the session that has waited longer", () => {
    const older = scoreAttention({
      kind: "blocked_question",
      since: "2026-09-20T11:00:00.000Z",
      session: session(),
      now,
    });
    const newer = scoreAttention({
      kind: "blocked_question",
      since: "2026-09-20T11:55:00.000Z",
      session: session(),
      now,
    });

    expect(older).toBeGreaterThan(newer);
  });

  it("prefers a session you can actually act on", () => {
    const actionable = scoreAttention({
      kind: "blocked_question",
      since: "2026-09-20T11:59:00.000Z",
      session: session({ hostSessionId: "c1" }),
      now,
    });
    const watchOnly = scoreAttention({
      kind: "blocked_question",
      since: "2026-09-20T11:59:00.000Z",
      session: session(),
      now,
    });

    expect(actionable).toBeGreaterThan(watchOnly);
  });
});

describe("sortAttention", () => {
  it("orders by score and stays stable for equal scores", () => {
    const items: AttentionItem[] = [
      { session: session({ key: "b" }), kind: "finished_unreviewed", score: 300, since: "2026-09-20T12:00:00.000Z" },
      { session: session({ key: "a" }), kind: "blocked_approval", score: 1000, since: "2026-09-20T12:00:00.000Z" },
      { session: session({ key: "c" }), kind: "finished_unreviewed", score: 300, since: "2026-09-20T12:00:00.000Z" },
    ];

    expect(sortAttention(items).map((item) => item.session.key)).toEqual(["a", "b", "c"]);
  });
});

describe("push policy", () => {
  it("interrupts only for approvals and questions (plans have no fleet kind)", () => {
    expect([...PUSH_KINDS].sort()).toEqual(["asked_question", "blocked_approval", "blocked_question"]);
    expect(PUSH_KINDS.has("stalled")).toBe(false);
    expect(PUSH_KINDS.has("looping")).toBe(false);
    expect(PUSH_KINDS.has("finished_unreviewed")).toBe(false);
  });

  it("still announces a blocked session wherever it runs", () => {
    expect(shouldPush("blocked_approval", session({ state: "awaiting_approval" }))).toBe(true);
    expect(shouldPush("blocked_question", session({ state: "awaiting_input" }))).toBe(true);
  });
});

describe("isStalled", () => {
  const now = Date.parse("2026-09-20T12:00:00.000Z");
  const minutesAgo = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

  it("flags a turn waiting on the model for over ten minutes", () => {
    expect(isStalled(session({ waitingOn: "model", waitingSince: minutesAgo(11) }), now)).toBe(true);
    // Thinking alone ran up to ten minutes on a real machine.
    expect(isStalled(session({ waitingOn: "model", waitingSince: minutesAgo(9) }), now)).toBe(false);
  });

  it("stays an attention item (not pushed), and outranks a finish", () => {
    expect(PUSH_KINDS.has("stalled")).toBe(false);
    const stalled = session({ waitingOn: "model", waitingSince: minutesAgo(12) });
    expect(classifyAttentions(stalled, 80, now)).toEqual(["stalled"]);
    // Without a clock, nothing is timed.
    expect(classifyAttentions(stalled)).toEqual([]);
  });
});

describe("Squeak-native chats", () => {
  it("push a question like Conductor's, and are actionable", () => {
    const native = session({ origin: "squeak", key: "squeak-native:n1", stateSource: "squeak" });
    expect(isActionable(native)).toBe(true);
    expect(shouldPush("finished_unreviewed", native)).toBe(false);
    expect(shouldPush("asked_question", native)).toBe(true);
    expect(shouldPush("blocked_approval", native)).toBe(true);
  });
});

describe("a looping session", () => {
  it("is its own attention kind while working (it does not push)", async () => {
    const { isLooping, classifyAttentions } = await import("./attention.js");
    const session = {
      key: "claude-transcript:x",
      state: "working",
      retired: false,
      origin: "terminal",
      contextPercent: null,
      looping: { key: "k", label: "Run npm test", count: 3, since: "2026-11-12T10:00:00.000Z" },
    } as unknown as import("./types.js").FleetSession;
    expect(isLooping(session)).toBe(true);
    expect(classifyAttentions(session, 80, Date.now())).toContain("looping");
    expect(classifyAttentions({ ...session, looping: null } as never, 80, Date.now())).not.toContain("looping");
  });

  it("counts toward needsYou only while working and not retired", async () => {
    const { needsYou } = await import("./types.js");
    const base = {
      state: "working",
      retired: false,
      looping: { key: "k", label: "Run npm test", count: 3, since: "2026-11-12T10:00:00.000Z" },
    } as never;
    expect(needsYou(base)).toBe(true);
    expect(needsYou({ ...(base as object), state: "finished" } as never)).toBe(false);
    expect(needsYou({ ...(base as object), retired: true } as never)).toBe(false);
    expect(needsYou({ ...(base as object), looping: null } as never)).toBe(false);
  });
});

describe("needsYou with a clock", () => {
  const now = Date.parse("2026-11-26T12:00:00.000Z");
  const hoursAgo = (h: number) => new Date(now - h * 3_600_000).toISOString();

  it("counts an unseen recent failure and a measured stall, but only where the caller gives a clock", async () => {
    const { needsYou } = await import("./types.js");
    const failed = { state: "error", asks: undefined, updatedAt: hoursAgo(1) } as never;
    expect(needsYou(failed)).toBe(false);
    expect(needsYou(failed, now)).toBe(true);
    expect(needsYou({ ...(failed as object), updatedAt: hoursAgo(25) } as never, now)).toBe(false);
    expect(needsYou({ ...(failed as object), errorSeenAt: hoursAgo(0) } as never, now)).toBe(false);
    const hanging = { state: "working", asks: undefined, stalled: true } as never;
    expect(needsYou(hanging)).toBe(false);
    expect(needsYou(hanging, now)).toBe(true);
  });
});

const T0 = Date.parse("2026-12-01T10:00:00Z");
const blocked = (key: string) => row(key, { state: "awaiting_approval", lastActivityAt: "2026-12-01T10:00:00.000Z" });
const row = (key: string, extra: Record<string, unknown> = {}) =>
  ({
    key,
    agent: "claude",
    origin: "squeak",
    title: key,
    state: "working",
    lastActivityAt: "2026-12-01T09:59:00.000Z",
    ...extra,
  }) as unknown as FleetSession;

describe("NoticeLog", () => {
  it("lists one notice after working -> approval, with the same id on every poll", () => {
    const log = new NoticeLog();
    log.observe([row("a")], T0 - 5000);
    log.observe([blocked("a")], T0);
    const first = log.list(T0 + 1000);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ sessionKey: "a", kind: "approval", since: "2026-12-01T10:00:00.000Z" });
    log.observe([blocked("a")], T0 + 3000);
    log.observe([blocked("a")], T0 + 6000);
    expect(log.list(T0 + 7000).map((n) => n.id)).toEqual(first.map((n) => n.id));
  });

  it("is silent for chats already waiting on the first poll after start", () => {
    const log = new NoticeLog();
    log.observe([blocked("a"), blocked("b")], T0);
    expect(log.list(T0)).toEqual([]);
    log.observe([blocked("a"), blocked("b")], T0 + 3000);
    expect(log.list(T0 + 3000)).toEqual([]);
  });

  const done = (key: string, extra: Record<string, unknown> = {}) =>
    row(key, { state: "finished", lastActivityAt: "2026-12-01T10:00:00.000Z", ...extra });

  it("working -> finished yields one finished notice with a stable id", () => {
    const log = new NoticeLog();
    log.observe([row("a")], T0 - 5000);
    log.observe([done("a")], T0);
    const first = log.list(T0 + 1000);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ sessionKey: "a", kind: "finished", since: "2026-12-01T10:00:00.000Z" });
    log.observe([done("a")], T0 + 3000);
    log.observe([done("a")], T0 + 6000);
    expect(log.list(T0 + 7000).map((n) => n.id)).toEqual(first.map((n) => n.id));
  });
});
