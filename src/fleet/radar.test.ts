import { stripMarkdown, summarizeOutcome } from "./card-text.js";
import type { TelegramInlineKeyboardButton } from "../types.js";
import { describe, expect, it } from "vitest";

import type { FleetSnapshot } from "./fleet-monitor.js";
import {
  attentionCardKeyboard,
  formatCountdown,
  diffSummaryKeyboard,
  radarKeyboard,
  renderAttentionCard,
  renderRadar,
  renderUsage,
} from "./radar.js";
import type { AttentionItem, FleetSession } from "./types.js";
import { withHost } from "./host-fixtures.js";

const now = Date.parse("2026-09-20T12:00:00.000Z");

/** The callback of a callback button; "" for a link button. */
function callbackData(button: TelegramInlineKeyboardButton | undefined): string {
  return button && "callback_data" in button ? button.callback_data : "";
}

function session(overrides: Partial<FleetSession> = {}): FleetSession {
  return {
    key: "claude-transcript:abc",
    source: "claude-transcript",
    agent: "claude",
    origin: "terminal",
    sourceId: "abc",
    agentSessionId: "abc",
    hostSessionId: null,
    cwd: "/Users/someone/repo",
    repoName: "repo",
    branch: "main",
    title: "Fix the parser",
    state: "working",
    detail: null,
    lastActivityAt: "2026-09-20T11:58:00.000Z",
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

function item(overrides: Partial<AttentionItem> = {}): AttentionItem {
  return {
    session: session({ state: "awaiting_approval" }),
    kind: "blocked_approval",
    score: 1000,
    since: "2026-09-20T11:50:00.000Z",
    ...overrides,
  };
}

function snapshot(overrides: Partial<FleetSnapshot> = {}): FleetSnapshot {
  return {
    sessions: [],
    attention: [],
    generatedAt: "2026-09-20T12:00:00.000Z",
    codexUsage: null,
    ...overrides,
    // The radar renders the active set; default it to whatever the test
    // supplied as sessions so each case reads as one list.
    active: overrides.active ?? overrides.sessions ?? [],
  };
}

describe("renderRadar, a looping session", () => {
  it("is counted and listed under Needs you, not Working, until the flag clears", () => {
    const looping = {
      looping: { key: "k", label: "Run npm test", count: 4, since: "2026-09-20T11:00:00.000Z" },
    };
    const text = renderRadar(
      snapshot({ sessions: [session({ key: "l", title: "Loopy", state: "working", ...looping })] }),
      now,
    );
    expect(text).toContain("1 needs you");
    expect(text).not.toContain("1 working");
    const cleared = renderRadar(snapshot({ sessions: [session({ key: "l", title: "Loopy", state: "working" })] }), now);
    expect(cleared).toContain("1 working");
    expect(cleared).not.toContain("needs you");
  });
});

describe("renderRadar", () => {
  it("lists each section newest first, even when an older session is the blocked one", () => {
    const text = renderRadar(
      snapshot({
        sessions: [
          session({ key: "w-old", title: "Old worker", state: "working", lastActivityAt: "2026-09-20T11:00:00.000Z" }),
          session({ key: "w-new", title: "New worker", state: "working", lastActivityAt: "2026-09-20T11:59:00.000Z" }),
          session({
            key: "b-old",
            title: "Old ask",
            state: "awaiting_input",
            lastActivityAt: "2026-09-20T10:00:00.000Z",
          }),
          session({
            key: "b-new",
            title: "New ask",
            state: "awaiting_input",
            lastActivityAt: "2026-09-20T11:30:00.000Z",
          }),
        ],
      }),
      now,
    );
    // Blocked stays its own section first; inside each section, newest first.
    expect(text.indexOf("New ask")).toBeLessThan(text.indexOf("Old ask"));
    expect(text.indexOf("Old ask")).toBeLessThan(text.indexOf("New worker"));
    expect(text.indexOf("New worker")).toBeLessThan(text.indexOf("Old worker"));
  });

  it("adds each session's own title only once two rows share a label", () => {
    // Same repo, same branch, same agent — a real, current scenario: two
    // Claude chats open on one Conductor workspace. Agent identity cannot
    // separate these; only the sessions' own titles can.
    const text = renderRadar(
      snapshot({
        sessions: [
          session({ key: "a", title: "Blume Conductor Master App" }),
          session({ key: "b", title: "Telegram Squeak message improve" }),
        ],
      }),
      now,
    );

    expect(text).toContain("(Blume Conductor Master App)");
    expect(text).toContain("(Telegram Squeak message improve)");
  });

  it("leads with what is blocking and counts each state", () => {
    const blocked = session({ state: "awaiting_approval", detail: "Claude needs permission to use Bash" });
    const text = renderRadar(snapshot({ sessions: [blocked, session({ state: "working" })] }), now);

    expect(text).toContain("1 needs you");
    expect(text).toContain("1 working");
    expect(text).toContain("needs approval");
    expect(text).toContain("repo · main");
  });

  it("puts blocked sessions above finished ones, and finished above working", () => {
    const text = renderRadar(
      snapshot({
        sessions: [
          session({ key: "w", state: "working", repoName: "working-repo" }),
          session({ key: "d", state: "finished", repoName: "done-repo" }),
          session({ key: "b", state: "awaiting_input", repoName: "blocked-repo" }),
        ],
      }),
      now,
    );

    // Distinct names on purpose: "repo" is a substring of "blocked-repo".
    expect(text.indexOf("blocked-repo")).toBeLessThan(text.indexOf("done-repo"));
    expect(text.indexOf("done-repo")).toBeLessThan(text.indexOf("working-repo"));
  });

  it("mentions the idle sessions it is hiding without listing them", () => {
    // Twenty-odd abandoned sessions are an archive, not a status display.
    const live = session({ state: "working" });
    const text = renderRadar(
      snapshot({
        sessions: [live, ...Array.from({ length: 12 }, (_, i) => session({ key: `idle${i}`, state: "idle" }))],
        active: [live],
      }),
      now,
    );

    expect(text).toContain("12 idle, hidden");
    expect(text).toContain("1 working");
  });
});

describe("git state on the radar", () => {
  const git = {
    branch: "ushuaia",
    filesChanged: 8,
    insertions: 312,
    deletions: 40,
    untracked: 0,
    ahead: 0,
    behind: 0,
    hasUpstream: false,
    aheadOfBase: 3,
  };

  it("says what the agent actually did, not just that it finished", () => {
    const text = renderRadar(snapshot({ sessions: [session({ state: "finished", git })] }), now);

    expect(text).toContain("+312/−40 · 8 files · 3 commits, not pushed");
  });
});

describe("renderAttentionCard", () => {
  it("says a stuck session seems stuck, what it waits on and for how long", () => {
    const text = renderAttentionCard(
      item({
        kind: "stalled",
        since: "2026-09-20T11:46:00.000Z",
        session: session({ state: "working", waitingOn: "model", detail: "Running Bash" }),
      }),
      now,
    );
    expect(text).toContain("— seems stuck");
    expect(text).toContain("No response from the model for 14m.");
    const api = renderAttentionCard(
      item({
        kind: "stalled",
        since: "2026-09-20T11:53:00.000Z",
        session: session({ state: "error", waitingOn: "api" }),
      }),
      now,
    );
    expect(api).toContain("Retrying API errors for 7m.");
  });

  const git = {
    branch: "x",
    filesChanged: 15,
    insertions: 283,
    deletions: 5,
    untracked: 0,
    ahead: 0,
    behind: 0,
    hasUpstream: false,
    aheadOfBase: 34,
  };

  it("fits a phone notification in three lines", () => {
    const text = renderAttentionCard(
      item({ session: session({ state: "awaiting_approval", detail: "Claude needs permission to run Bash" }) }),
      now,
    );

    expect(text.split("\n").filter(Boolean).length).toBeLessThanOrEqual(3);
    expect(text).toContain("needs approval");
    expect(text).toContain("Claude needs permission to run Bash");
  });

  it("keeps a diffstat off a blocked card, where the question is the point", () => {
    const text = renderAttentionCard(
      item({
        session: session({ state: "awaiting_approval", hostSessionId: "c1", detail: "Run `rm -rf dist`?", git }),
      }),
      now,
    );

    expect(text).not.toContain("15 files");
  });
});

describe("radarKeyboard", () => {
  it("keeps callback data inside Telegram's 64-byte limit", () => {
    const blocked = item({ session: session({ key: "claude-transcript:e92089c1-5db6-4404-8a36-3909d139a033" }) });
    const keyboard = radarKeyboard(snapshot({ attention: [blocked] }), () => 12345);

    for (const row of keyboard) {
      for (const button of row) {
        expect(Buffer.byteLength(callbackData(button))).toBeLessThanOrEqual(64);
        expect(button.text.length).toBeLessThanOrEqual(40);
      }
    }
  });
});

describe("a finish that asks", () => {
  const asking = session({
    state: "finished",
    hostSessionId: "c1",
    asks: "Want me to open a PR?",
    detail: "Pushed the branch and CI is green.",
  });

  it("counts under needs you on the radar, with the question as its line", () => {
    const text = renderRadar(snapshot({ sessions: [asking] }), now);
    expect(text).toContain("1 needs you");
    expect(text).not.toContain("1 done");
    expect(text).toContain("🔴");
    expect(text).toContain("asks you · Want me to open a PR?");
  });
});

describe("attentionCardKeyboard", () => {
  it("offers Reply only when there is a Conductor session behind it", () => {
    const external = attentionCardKeyboard(item(), 1).flat();
    const conductorBacked = attentionCardKeyboard(
      item({ session: session({ state: "awaiting_input", hostSessionId: "c1" }) }),
      1,
    ).flat();

    expect(external.some((button) => button.text === "Reply")).toBe(false);
    expect(conductorBacked.some((button) => button.text === "Reply")).toBe(true);
    // The diff needs no control channel, so it is offered even for
    // sessions the bot cannot drive — and it is the only card button left.
    expect(external.some((button) => button.text === "View Diff")).toBe(true);
  });
});

describe("diffSummaryKeyboard", () => {
  function diffWith(count: number) {
    return {
      baseRef: "origin/main",
      files: Array.from({ length: count }, (_, index) => ({
        path: `src/very/deeply/nested/path/to/file${index}.ts`,
        insertions: 1,
        deletions: 0,
        binary: false,
        untracked: false,
      })),
      insertions: count,
      deletions: 0,
      truncated: false,
    };
  }

  it("indexes buttons by absolute position so paging opens the right file", () => {
    const rows = diffSummaryKeyboard(diffWith(20), 42, 1);
    const fileButtons = rows.flat().filter((button) => /^fleet:diff:42:\d+$/.test(callbackData(button)));

    expect(callbackData(fileButtons[0])).toBe("fleet:diff:42:8");
  });

  it("offers paging only when there is more than one page", () => {
    const single = diffSummaryKeyboard(diffWith(3), 42, 0).flat();
    const many = diffSummaryKeyboard(diffWith(20), 42, 0).flat();

    expect(single.some((button) => button.text === "More files")).toBe(false);
    expect(many.some((button) => button.text === "More files")).toBe(true);
    // No Prev on the first page.
    expect(many.some((button) => button.text === "Prev")).toBe(false);
    expect(
      diffSummaryKeyboard(diffWith(20), 42, 1)
        .flat()
        .some((button) => button.text === "Prev"),
    ).toBe(true);
  });
});

describe("formatCountdown", () => {
  it("counts down to a future instant rather than reporting elapsed time", () => {
    expect(formatCountdown("2026-09-20T12:03:00.000Z", now)).toBe("3m");
    expect(formatCountdown("2026-09-20T14:30:00.000Z", now)).toBe("2h 30m");
    expect(formatCountdown("2026-09-22T12:00:00.000Z", now)).toBe("2d");
  });
});

describe("renderUsage", () => {
  it("shows Codex's real quota and Claude's estimated cost, heaviest session first", () => {
    const text = renderUsage(
      {
        codexUsage: {
          planType: null,
          primary: { usedPercent: 42.4, windowMinutes: 300, resetsAt: "2026-09-20T14:10:00.000Z" },
          secondary: { usedPercent: 18, windowMinutes: 10080, resetsAt: "2026-09-23T16:00:00.000Z" },
          hasCredits: false,
          creditBalance: null,
          observedAt: "2026-09-20T12:00:00.000Z",
        },
        active: [
          session({ key: "a", branch: "cheap", costUsd: 0.5 }),
          session({ key: "b", branch: "dear", costUsd: 3.25 }),
          session({ key: "c", branch: "codex", agent: "codex", costUsd: null }),
        ],
      },
      now,
    );
    expect(text).toContain("Codex · 5h: 42% used, resets in 2h 10m");
    expect(text).toMatch(/Codex · .*: 18% used, resets in 3d 4h/);
    expect(text).toContain("Claude · ~$3.75 est. cost across 2 active sessions");
    expect(text.indexOf("dear")).toBeLessThan(text.indexOf("cheap"));
    // Never "no limit": the limit exists, Squeak just has not read it.
    expect(text).toContain("Claude · limit not seen yet");
  });

  it("shows Claude's real plan limit from the last reading, with its age", () => {
    const text = renderUsage({ codexUsage: null, active: [] }, now, {
      fiveHour: { utilization: 0.14, resetsAt: "2026-09-20T14:05:00.000Z" },
      sevenDay: { utilization: 0.05, resetsAt: "2026-09-18T00:00:00.000Z" },
      observedAt: "2026-09-20T11:48:00.000Z",
    });
    expect(text).toContain("Claude · 5h: 14% used, resets in 2h 5m · read 12m ago");
    expect(text).toContain("Claude · 7d: reset since the last reading (was 5%)");
    expect(text).not.toContain("not seen yet");
  });

  it("does not pass off a reading from before the window reset as current", () => {
    const text = renderUsage(
      {
        codexUsage: {
          planType: null,
          primary: { usedPercent: 61, windowMinutes: 300, resetsAt: "2026-09-20T11:00:00.000Z" },
          secondary: null,
          hasCredits: false,
          creditBalance: null,
          observedAt: "2026-09-20T06:00:00.000Z",
        },
        active: [],
      },
      now,
    );
    expect(text).toContain("Codex · 5h: reset since Codex last reported (was 61%)");
  });
});

describe("streamName", () => {
  it("prefers a Squeak stream's title over its branch, and never shows a detached HEAD", async () => {
    const { streamName } = await import("./radar.js");
    expect(streamName({ branch: "sibhi/wood-duck", workspaceTitle: "Wood Duck" })).toBe("Wood Duck");
    expect(streamName({ branch: "sibhi/wood-duck" })).toBe("sibhi/wood-duck");
    expect(streamName({ branch: "HEAD" })).toBeNull();
  });
});

describe("card-text", () => {
  it("drops fenced code rather than printing punctuation", () => {
    expect(stripMarkdown("Ran it:\n```bash\nnpm run ci\n```\nIt passes.")).toBe("Ran it: It passes.");
  });

  it("stops at a sentence boundary instead of clipping mid-word", () => {
    const text =
      "Rewrote the push card so each line earns its place. " +
      "Removed the commit count, which nobody reads from a lock screen. " +
      "Added a regression test for the new shape and reran the suite.";

    const summary = summarizeOutcome(text, 100);

    expect(summary).toBe("Rewrote the push card so each line earns its place.");
    expect(summary).not.toContain("…");
  });
});
