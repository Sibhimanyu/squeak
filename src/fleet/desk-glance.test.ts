import { readFileSync, writeFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { deskGlanceOf, DESK_LIST_LIMIT, DESK_REPLY_CHARS, type DeskGlanceInput } from "./desk-glance.js";
import { deriveDuckState, deskMoodOf } from "./duck-mood.js";
import type { AttentionItem, FleetSession } from "./types.js";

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

const finished = (key: string): AttentionItem => ({
  session: session(key, { state: "finished" }),
  kind: "finished_unreviewed",
  score: 300,
  since: "2026-12-03T11:59:50.000Z",
});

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

  it("lists only Rooms with something unread, mentions first", () => {
    expect(richGlance().rooms).toEqual([
      { pondId: "p-stutalk", unread: 3, mentions: 1 },
      { pondId: "p-quiet", unread: 2, mentions: 0 },
    ]);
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

  it("is empty and asleep with nothing active", () => {
    expect(deskGlanceOf(input([]))).toEqual({ mood: "asleep", needsYou: [], working: [], rooms: [], replies: [] });
  });

  it("caps each list", () => {
    const many = Array.from({ length: DESK_LIST_LIMIT + 5 }, (_, i) => session(`w${i}`, { cwd: `/stutalk/${i}` }));
    const rooms = Object.fromEntries(many.map((s) => [s.key, { unread: 1, mentions: 0 }]));
    const g = deskGlanceOf(input(many, { rooms }));
    expect(g.working[0]!.ducks).toHaveLength(DESK_LIST_LIMIT);
    expect(g.rooms).toHaveLength(DESK_LIST_LIMIT);
  });
});

describe("deskMoodOf", () => {
  const duck = (active: FleetSession[], attention: AttentionItem[] = []) => deriveDuckState(active, attention, NOW);

  it("maps the daemon's mood to the six desk moods", () => {
    expect(deskMoodOf(duck([]), true)).toBe("asleep");
    expect(deskMoodOf(duck([session("i", { state: "idle" })]), true)).toBe("idle");
    expect(deskMoodOf(duck([session("w")]), true)).toBe("working");
    expect(deskMoodOf(duck([session("f", { state: "finished" })], [finished("f")]), true)).toBe("finished");
    expect(deskMoodOf(duck([session("n", { state: "awaiting_approval" })]), true)).toBe("needs_you");
  });

  it("is offline when the host does not answer, except that needs you still wins", () => {
    expect(deskMoodOf(duck([]), false)).toBe("offline");
    expect(deskMoodOf(duck([session("w")]), false)).toBe("offline");
    expect(deskMoodOf(duck([session("n", { state: "awaiting_approval" })]), false)).toBe("needs_you");
  });

  it("rides on the glance", () => {
    expect(deskGlanceOf(input([session("w")], { hostReachable: false })).mood).toBe("offline");
    expect(deskGlanceOf(input([session("w")])).mood).toBe("working");
  });

  it("keeps idle (awake, nothing running) apart from asleep (nothing open)", () => {
    expect(deskGlanceOf(input([session("i", { state: "idle" })])).mood).toBe("idle");
    expect(deskGlanceOf(input([session("i", { state: "idle" })], { hostReachable: false })).mood).toBe("offline");
    expect(deskGlanceOf(input([])).mood).toBe("asleep");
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

  it("clips a long reply to one line's worth, newest first, five at most", () => {
    const long = "word ".repeat(80);
    const g = deskGlanceOf(
      input([
        reply("a", { detail: long, lastActivityAt: "2026-12-03T11:59:10.000Z" }),
        ...["b", "c", "d", "e", "f"].map((k, i) => reply(k, { lastActivityAt: `2026-12-03T11:59:${20 + i}.000Z` })),
      ]),
    );
    expect(g.replies.map((r) => r.key)).toEqual(["f", "e", "d", "c", "b"]);
    const clipped = deskGlanceOf(input([reply("a", { detail: long })])).replies[0]!.text;
    expect(clipped.length).toBeLessThanOrEqual(DESK_REPLY_CHARS);
    expect(clipped.endsWith("…")).toBe(true);
  });
});

describe("Mac fixture", () => {
  it("matches what the daemon builds now (regenerate with UPDATE_FIXTURES=1)", () => {
    const text = `${JSON.stringify({ deskGlance: richGlance() }, null, 2)}\n`;
    if (process.env.UPDATE_FIXTURES === "1") writeFileSync(FIXTURE, text);
    expect(readFileSync(FIXTURE, "utf8"), "desk-glance/state.json drifted: rerun with UPDATE_FIXTURES=1").toBe(text);
  });
});
