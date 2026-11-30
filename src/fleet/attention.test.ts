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
import type { AttentionItem, FleetSession, FleetState } from "./types.js";
import { withConductorHost } from "./host-fixtures.js";

function session(overrides: Partial<FleetSession> = {}): FleetSession {
  return {
    key: "k",
    source: "claude-transcript",
    agent: "claude",
    origin: "terminal",
    sourceId: "s",
    agentSessionId: "s",
    conductorSessionId: null,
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
    ...withConductorHost(overrides),
  };
}

describe("classifyAttentions", () => {
  it("an errored chat the person already opened or dismissed asks for nothing", () => {
    expect(classifyAttentions(session({ state: "error" }))).toEqual(["errored"]);
    expect(classifyAttentions(session({ state: "error", errorSeenAt: "2026-11-26T10:00:00Z" }))).toEqual([]);
  });

  it("an error older than the 24 h window (by last activity) yields no errored item", () => {
    const now = Date.parse("2026-11-26T12:00:00.000Z");
    const hoursAgo = (h: number) => new Date(now - h * 3_600_000).toISOString();
    expect(classifyAttentions(session({ state: "error", lastActivityAt: hoursAgo(25) }), 80, now)).toEqual([]);
    expect(classifyAttentions(session({ state: "error", lastActivityAt: hoursAgo(23) }), 80, now)).toEqual(["errored"]);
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

  it("flags a session that is close to compacting", () => {
    expect(classifyAttentions(session({ state: "working", contextPercent: 90 }))).toEqual(["context_pressure"]);
  });

  it("reports both reasons when a finished session is also nearly full", () => {
    // A session can want attention for more than one reason at once.
    expect(classifyAttentions(session({ state: "finished", contextPercent: 90 }))).toEqual([
      "finished_unreviewed",
      "context_pressure",
    ]);
  });

  it("leaves a comfortable context alone", () => {
    expect(classifyAttentions(session({ state: "working", contextPercent: 40 }))).toEqual([]);
  });

  it("respects a custom threshold", () => {
    expect(classifyAttentions(session({ state: "working", contextPercent: 70 }), 60)).toEqual(["context_pressure"]);
  });

  it("does not raise context pressure on a session that has gone quiet", () => {
    // Compacting only costs you on a session you are still going to use.
    expect(classifyAttentions(session({ state: "idle", contextPercent: 95 }))).toEqual([]);
  });

  it("stops nagging about a workspace the user already marked done", () => {
    expect(classifyAttentions(session({ state: "finished", contextPercent: 95, retired: true }))).toEqual([]);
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
    expect(shouldPush("asked_question", session({ conductorSessionId: "c1" }))).toBe(true);
    expect(shouldPush("asked_question", session({ origin: "terminal", transcriptPath: "/t.jsonl" }))).toBe(true);
  });

  it("stays on the radar for a session nothing can answer", () => {
    expect(
      shouldPush("asked_question", session({ origin: "terminal", transcriptPath: "/t.jsonl", alive: false })),
    ).toBe(false);
    expect(shouldPush("asked_question", session({ origin: "terminal" }))).toBe(false);
    expect(shouldPush("asked_question", session({ origin: "sdk", transcriptPath: "/t.jsonl" }))).toBe(false);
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
      session: session({ conductorSessionId: "c1" }),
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

  it("does not interrupt for things that are merely worth knowing", () => {
    // These sit on the radar; a notification for them would be noise.
    expect(PUSH_KINDS.has("errored")).toBe(false);
    expect(PUSH_KINDS.has("context_pressure")).toBe(false);
  });

  it("never announces a quiet finish, Conductor or not", () => {
    const conductor = session({ state: "finished", conductorSessionId: "c1" });
    expect(shouldPush("finished_unreviewed", conductor)).toBe(false);
    expect(shouldPush("finished_unreviewed", session({ state: "finished" }))).toBe(false);
  });

  it("still announces a blocked session wherever it runs", () => {
    expect(shouldPush("blocked_approval", session({ state: "awaiting_approval" }))).toBe(true);
    expect(shouldPush("blocked_question", session({ state: "awaiting_input" }))).toBe(true);
  });

  it("never announces a radar-only kind, Conductor or not", () => {
    expect(shouldPush("errored", session({ conductorSessionId: "c1" }))).toBe(false);
    expect(shouldPush("context_pressure", session({ conductorSessionId: "c1" }))).toBe(false);
  });
});

describe("isActionable", () => {
  it("is true only when the bridge has a Conductor session to drive", () => {
    expect(isActionable(session({ conductorSessionId: "c1" }))).toBe(true);
    expect(isActionable(session())).toBe(false);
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

  it("flags API retries sooner, at five minutes", () => {
    expect(isStalled(session({ waitingOn: "api", waitingSince: minutesAgo(6) }), now)).toBe(true);
    expect(isStalled(session({ waitingOn: "api", waitingSince: minutesAgo(4) }), now)).toBe(false);
  });

  it("never flags a running tool, however long: builds and test suites take time", () => {
    expect(isStalled(session({ waitingOn: "tool", waitingSince: minutesAgo(90) }), now)).toBe(false);
  });

  it("only flags a session that is working, by Squeak's word or Conductor's", () => {
    const quiet = { waitingOn: "model" as const, waitingSince: minutesAgo(30) };
    expect(isStalled(session({ ...quiet, state: "idle" }), now)).toBe(false);
    expect(isStalled(session({ ...quiet, state: "error", hostState: "working" }), now)).toBe(true);
    expect(isStalled(session({ ...quiet, retired: true }), now)).toBe(false);
  });

  it("takes a hook heard since the last entry as a sign of life", () => {
    const quiet = session({
      waitingOn: "model",
      waitingSince: minutesAgo(30),
      stateSource: "hook",
      lastActivityAt: minutesAgo(1),
    });
    expect(isStalled(quiet, now)).toBe(false);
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

  it("are not stalled by the 10/5 min transcript timer: the event clock (stallOf) decides (01.10a)", () => {
    const now = Date.parse("2026-09-20T12:00:00.000Z");
    const native = session({
      origin: "squeak",
      key: "squeak-native:n1",
      stateSource: "squeak",
      waitingOn: "model",
      waitingSince: new Date(now - 30 * 60_000).toISOString(),
    });
    expect(classifyAttentions(native, 80, now)).toEqual([]);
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
