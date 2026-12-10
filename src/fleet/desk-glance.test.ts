import { readFileSync, writeFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { deskGlanceOf, type DeskGlanceInput } from "./desk-glance.js";
import { deriveDuckState } from "./duck-mood.js";
import type { FleetSession, FleetState } from "./types.js";

const NOW = Date.parse("2026-12-03T12:00:00.000Z");
const FIXTURE = new URL("../../macos/Tests/SqueakMacCoreTests/Fixtures/desk-glance/state.json", import.meta.url);

function session(key: string, extra: Partial<FleetSession> = {}): FleetSession {
  return {
    key,
    source: "squeak",
    agent: "claude",
    origin: "squeak",
    sourceId: key,
    agentSessionId: key,
    hostSessionId: `h-${key}`,
    cwd: null,
    repoName: "squeak",
    branch: "main",
    title: `Chat ${key}`,
    state: "working",
    detail: null,
    lastActivityAt: "2026-12-03T11:59:00.000Z",
    transcriptPath: null,
    contextPercent: null,
    retired: false,
    baseRef: null,
    costUsd: null,
    pid: null,
    alive: true,
    git: null,
    stateSource: "squeak",
    ...extra,
  };
}

const pondOf = (s: FleetSession): string | null =>
  s.cwd?.startsWith("/stutalk") ? "p-stutalk" : s.cwd ? "p-other" : null;

function input(active: FleetSession[], over: Partial<DeskGlanceInput> = {}): DeskGlanceInput {
  return { active, attention: [], nowMs: NOW, pondIdOf: pondOf, rooms: {}, hostReachable: true, ...over };
}

/** The case the Swift decoder reads (`Fixtures/desk-glance/state.json`). */
function richGlance() {
  const active = [
    session("a", { state: "working", cwd: "/stutalk/a", duckName: "Poppy", detail: "Editing the router" }),
    session("b", { state: "working", cwd: "/stutalk/b", duckName: "Dash", lastActivityAt: "2026-12-03T11:58:00.000Z" }),
    session("c", { state: "working", cwd: "/other/c", title: "Lint pass", lastActivityAt: "2026-12-03T11:50:00.000Z" }),
    session("d", {
      state: "finished",
      cwd: "/stutalk/d",
      duckName: "Moss",
      asks: "Want me to open a PR?",
      lastActivityAt: "2026-12-03T11:40:00.000Z",
    }),
    session("e", { state: "working", title: "No pond" }),
    session("f", {
      state: "finished",
      cwd: "/stutalk/f",
      duckName: "Tilly",
      detail: "Sunrise it is. Updated the card.",
      lastActivityAt: "2026-12-03T11:59:50.000Z",
    }),
  ];
  return deskGlanceOf(
    input(active, {
      rooms: {
        "p-stutalk": { unread: 3, mentions: 1 },
        "p-other": { unread: 0, mentions: 0 },
        "p-quiet": { unread: 2, mentions: 0 },
      },
    }),
  );
}

describe("deskGlanceOf", () => {
  it("lists a chat that asks under needs you, not under working", () => {
    const g = richGlance();
    expect(g.needsYou.map((n) => n.key)).toEqual(["d"]);
    expect(g.needsYou[0]).toMatchObject({
      reason: "question",
      urgency: "now",
      duckName: "Moss",
      pondId: "p-stutalk",
      ask: "Want me to open a PR?",
    });
    expect(g.working.flatMap((p) => p.ducks.map((d) => d.key))).not.toContain("d");
  });

  it("groups working Ducks by Pond, the busiest-newest Pond first and newest Duck first", () => {
    const g = richGlance();
    expect(g.working.map((p) => p.pondId)).toEqual(["p-stutalk", null, "p-other"]);
    expect(g.working[0]!.ducks.map((d) => d.key)).toEqual(["a", "b"]);
    expect(g.working[0]!.ducks[0]).toEqual({
      key: "a",
      title: "Chat a",
      duckName: "Poppy",
      line: "Editing the router",
    });
  });

  it("orders needs you newest first (the one order, needsYouOrder)", () => {
    const g = deskGlanceOf(
      input([
        session("old", { state: "awaiting_input", lastActivityAt: "2026-12-03T10:00:00.000Z" }),
        session("new", { state: "awaiting_approval", lastActivityAt: "2026-12-03T11:00:00.000Z" }),
      ]),
    );
    expect(g.needsYou.map((n) => n.key)).toEqual(["new", "old"]);
  });
});

describe("replies (27.11)", () => {
  const reply = (key: string, extra: Partial<FleetSession> = {}) =>
    session(key, { state: "finished", detail: "Done.", lastActivityAt: "2026-12-03T11:59:50.000Z", ...extra });

  it("lists a reply that just landed, with the Duck's own words", () => {
    const g = richGlance();
    expect(g.replies).toEqual([
      {
        key: "f",
        title: "Chat f",
        duckName: "Tilly",
        text: "Sunrise it is. Updated the card.",
        at: "2026-12-03T11:59:50.000Z",
      },
    ]);
  });

  it("drops what is not a reply: old turns, questions, the placeholder, working chats", () => {
    const g = deskGlanceOf(
      input([
        reply("old", { lastActivityAt: "2026-12-03T11:57:00.000Z" }),
        reply("asks", { asks: "Open a PR?" }),
        reply("none", { detail: "Turn finished" }),
        reply("blank", { detail: "   " }),
        reply("null", { detail: null }),
        reply("future", { lastActivityAt: "2026-12-03T12:05:00.000Z" }),
        session("w", { state: "working", detail: "Editing" }),
        reply("ok"),
      ]),
    );
    expect(g.replies.map((r) => r.key)).toEqual(["ok"]);
  });
});

describe("Mac fixture", () => {
  it("matches what the daemon builds now (regenerate with UPDATE_FIXTURES=1)", () => {
    const text = `${JSON.stringify({ deskGlance: richGlance() }, null, 2)}\n`;
    if (process.env.UPDATE_FIXTURES === "1") writeFileSync(FIXTURE, text);
    expect(readFileSync(FIXTURE, "utf8"), "desk-glance/state.json drifted: rerun with UPDATE_FIXTURES=1").toBe(text);
  });
});

const MOOD_NOW = Date.parse("2026-09-21T12:00:00.000Z");

function moodSession(state: FleetState, key: string = state): FleetSession {
  return {
    key,
    source: "conductor",
    agent: "claude",
    origin: "conductor",
    sourceId: key,
    agentSessionId: key,
    hostSessionId: key,
    cwd: null,
    repoName: "repo",
    branch: "main",
    title: null,
    state,
    detail: null,
    lastActivityAt: "2026-09-21T11:59:00.000Z",
    transcriptPath: null,
    contextPercent: null,
    retired: false,
    baseRef: null,
    costUsd: null,
    pid: null,
    alive: true,
    git: null,
    stateSource: "host",
  };
}

describe("deriveDuckState", () => {
  it("needs you while a working session repeats a failing step, and works again once it clears", () => {
    const looping = {
      ...moodSession("working", "loop"),
      looping: { key: "k", label: "Run npm test", count: 4, since: "2026-09-21T11:50:00.000Z" },
    };
    const state = deriveDuckState([looping], [], MOOD_NOW);
    expect(state.mood).toBe("needs_you");
    expect(state.blockedCount).toBe(1);
    expect(state.workingCount).toBe(0);
    expect(deriveDuckState([{ ...looping, looping: null }], [], MOOD_NOW)).toMatchObject({
      mood: "working",
      blockedCount: 0,
      workingCount: 1,
    });
  });

  it("counts what the badge needs", () => {
    const state = deriveDuckState(
      [moodSession("awaiting_input", "a"), moodSession("awaiting_approval", "b"), moodSession("working", "c")],
      [],
      MOOD_NOW,
    );

    expect(state.blockedCount).toBe(2);
    expect(state.workingCount).toBe(1);
  });
});
