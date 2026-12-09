import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { captionOf } from "./room-caption.js";
import type { RoomTask, RoomTaskItem } from "./room-task-types.js";
import { taskActionsOf } from "./task-actions.js";
import type { TaskView } from "./work-state/types.js";
import {
  buildSplitCard,
  buildWorkCard,
  CARD_FILES_MAX,
  OUTCOME_TEXT_MAX,
  outcomeSentence,
  cardTitle,
  factsFromMilestones,
  plainStep,
  taskViewOfRow,
  type OpenRequestFact,
  type WorkCard,
  type WorkCardInput,
  type WorkDecision,
} from "./room-work-card.js";

/** A card input as the tests write it: the open request (if any) and a view made from the Task row, unless one is given. */
type CardIn = Omit<WorkCardInput, "view"> & { view?: TaskView; request?: OpenRequestFact | null };
const build = (i: CardIn): WorkCard => {
  const { request, view, ...rest } = i;
  return buildWorkCard({ ...rest, view: view ?? taskViewOfRow(i.task, "pond", request) });
};

const T0 = 1_700_000_000_000;

const task = (over: Partial<RoomTask> = {}): RoomTask => ({
  id: "t1",
  messageId: "p1",
  text: "Fix the footer cutoff",
  title: "Fix the footer cutoff",
  state: "working",
  discussion: [],
  createdAt: T0,
  updatedAt: T0 + 60_000,
  handedTo: { sessionId: "s1", duckId: "d1", title: "Pip", newThread: false },
  ...over,
});

const input = (over: Partial<CardIn> = {}): CardIn => ({
  task: task(),
  askedBy: { kind: "person", id: "owner", name: "Sibhi" },
  duck: { duckId: "d1", name: "Pip", sessionId: "s1" },
  steps: {
    stepCount: 3,
    running: "Run swift test",
    files: [{ path: "Footer.swift", edited: true }],
    startedAt: T0 + 1000,
  },
  version: 7,
  ...over,
});

describe("work card status", () => {
  it("working: a running step in plain words, steps, files, no moment", () => {
    const c = build(input());
    expect(c).toMatchObject({
      id: "t1",
      postId: "p1",
      title: "Fix the footer cutoff",
      status: "working",
      stepCount: 3,
      currentStep: "Running swift test",
      startedAt: T0 + 1000,
      files: [{ path: "Footer.swift", edited: true }],
      decisions: [],
      version: 7,
    });
    expect(c.moment).toBeUndefined();
    expect(c.endedAt).toBeUndefined();
    expect(c.outcome).toBeUndefined();
  });

  it("waiting: a paused or stopped working Task, and a Task not taken up", () => {
    for (const t of [
      task({ paused: { at: T0 } }),
      task({ stopped: { by: "Sam", at: T0 } }),
      task({ state: "waiting" }),
    ]) {
      const c = build(input({ task: t }));
      expect(c.status).toBe("waiting");
      expect(c.currentStep).toBeUndefined();
    }
  });

  it("asking a question: the moment carries the request id, options and free text; no current step", () => {
    const c = build(
      input({
        request: {
          kind: "question",
          requestId: "rq1",
          text: "Merge now or wait for #214?",
          options: ["Merge now", "Wait"],
        },
      }),
    );
    expect(c.status).toBe("asking");
    expect(c.currentStep).toBeUndefined();
    expect(c.moment).toEqual({
      kind: "question",
      requestId: "rq1",
      text: "Merge now or wait for #214?",
      options: ["Merge now", "Wait"],
      freeText: true,
    });
  });

  it("asking approval: the command is carried", () => {
    const c = build(
      input({
        request: { kind: "approval", requestId: "rq2", text: "Run a command", command: "scripts/notarise.sh 0.2.55" },
      }),
    );
    expect(c.status).toBe("asking");
    expect(c.moment).toEqual({
      kind: "approval",
      requestId: "rq2",
      text: "Run a command",
      command: "scripts/notarise.sh 0.2.55",
    });
  });

  it("done with an open PR: a result moment, not settled into a merge", () => {
    const pr = { number: 214, url: "https://github.com/o/r/pull/214", state: "open" as const };
    const c = build(
      input({
        task: task({ state: "done", summary: "Footer fits at every width." }),
        pr,
        diffstat: { files: 3, added: 40, removed: 9 },
      }),
    );
    expect(c.status).toBe("done");
    expect(c.currentStep).toBeUndefined();
    expect(c.moment).toEqual({
      kind: "result",
      pr,
      diffstat: { files: 3, added: 40, removed: 9 },
      summary: "Footer fits at every width.",
    });
    expect(c.outcome).toBe("Done");
    expect(c.endedAt).toBe(T0 + 60_000);
  });

  it("done with the PR merged or a release: settled with the outcome line", () => {
    const merged = build(input({ task: task({ state: "done" }), pr: { number: 214, url: "u", state: "merged" } }));
    expect(merged.outcome).toBe("PR #214 merged");
    expect(merged.endedAt).toBeDefined();
    const released = build(
      input({
        task: task({ state: "done" }),
        pr: { number: 214, url: "u", state: "merged" },
        release: { version: "0.2.55", url: "r" },
      }),
    );
    expect(released.outcome).toBe("Released 0.2.55");
  });

  it("failed: dropped, three failures, or blocked, with a failure moment and Retry from the failed step", () => {
    const dropped = build(input({ task: task({ state: "dropped" }) }));
    expect(dropped).toMatchObject({ status: "failed", outcome: "Dropped" });
    const needs = build(
      input({
        task: task({ failures: 3, needsYou: { reason: "Publishing the appcast", at: T0 } }),
        errorText: "gh: 401 bad credentials\nmore",
        steps: { stepCount: 5, files: [], failedStep: "Run publish.sh" },
      }),
    );
    expect(needs.status).toBe("failed");
    expect(needs.outcome).toBe("Failed: Publishing the appcast");
    expect(needs.currentStep).toBeUndefined();
    expect(needs.moment).toEqual({
      kind: "failure",
      title: "Publishing the appcast",
      detail: "gh: 401 bad credentials\nmore",
      retryFrom: "Run publish.sh",
    });
    expect(build(input({ task: task({ state: "blocked" }) })).status).toBe("failed");
  });

  it("an open request wins over a working Task but not over a settled one", () => {
    const request = { kind: "approval" as const, requestId: "r", text: "x" };
    expect(build(input({ request })).status).toBe("asking");
    expect(build(input({ request, task: task({ state: "done" }) })).status).toBe("done");
  });

  it("stamps decisions oldest first and the ship stamp rides on the result", () => {
    const d = (kind: WorkDecision["kind"], at: number): WorkDecision => ({
      kind,
      choice: kind,
      by: { id: "m1", name: "Asha" },
      at,
    });
    const c = build(input({ task: task({ state: "done", decisions: [d("ship", 30), d("answer", 10)] }) }));
    expect(c.decisions.map((x) => x.at)).toEqual([10, 30]);
    expect(c.moment).toMatchObject({ kind: "result", shipped: { kind: "ship", at: 30 } });
  });
});

describe("work card files and steps", () => {
  it("keeps first-touched order and caps the files", () => {
    const files = Array.from({ length: 12 }, (_, i) => ({ path: `f${i}.swift`, edited: i % 2 === 0 }));
    const c = build(input({ steps: { stepCount: 12, files } }));
    expect(c.files).toHaveLength(CARD_FILES_MAX);
    expect(c.files.map((f) => f.path)).toEqual(files.slice(0, CARD_FILES_MAX).map((f) => f.path));
    expect(c.files[1]).toEqual({ path: "f1.swift", edited: false });
  });

  it("uses the Task's creation time when the log has no turn start", () => {
    expect(build(input({ steps: { stepCount: 0, files: [] } })).startedAt).toBe(T0);
  });

  it("says steps in plain words and keeps labels it does not know", () => {
    expect(plainStep("Run swift test")).toBe("Running swift test");
    expect(plainStep("Edit Footer.swift")).toBe("Editing Footer.swift");
    expect(plainStep('Search for "footer"')).toBe('Searching for "footer"');
    expect(plainStep("Update the plan")).toBe("Updating the plan");
    expect(plainStep("Build the app")).toBe("Build the app");
    expect(plainStep(`Run ${"x".repeat(200)}`).length).toBeLessThanOrEqual(80);
  });

  it("reads a merged PR and a release off the milestones", () => {
    expect(factsFromMilestones(["Done: a", "Pull request #41 is merged", "Version 2.4.0 is released"])).toEqual({
      pr: { number: 41, url: "", state: "merged" },
      release: { version: "2.4.0", url: "" },
    });
    expect(factsFromMilestones([])).toEqual({});
  });
});

describe("sidebar caption words", () => {
  const now = T0 + 2 * 86_400_000;
  it("says what each state is", () => {
    expect(captionOf({ state: "working", step: "Run swift test", now })).toBe("now: Running swift test…");
    expect(captionOf({ state: "working", now })).toBe("now: Working…");
    expect(captionOf({ state: "waiting", asking: "approval", now })).toBe("Needs you: approval");
    expect(captionOf({ state: "waiting", asking: "question", now })).toBe("Needs you: question");
    expect(captionOf({ state: "idle", settled: "PR #214 merged", now })).toBe("Done · PR #214 merged");
    expect(captionOf({ state: "idle", settled: "Failed: Publishing the appcast", now })).toBe(
      "Failed: Publishing the appcast",
    );
    expect(captionOf({ state: "error", failure: "Publishing the appcast", now })).toBe(
      "Failed: Publishing the appcast",
    );
    expect(captionOf({ state: "idle", finished: true, now })).toBe("Done");
    expect(captionOf({ state: "idle", idleSince: T0, now })).toBe("Idle · 2d. Mention to wake");
    expect(captionOf({ state: "idle", idleSince: now - 5 * 60_000, now })).toBe("Idle · 5m. Mention to wake");
    expect(captionOf({ state: "idle", idleSince: now - 3 * 3_600_000, now })).toBe("Idle · 3h. Mention to wake");
    expect(captionOf({ state: "idle", now })).toBe("Idle. Mention to wake");
  });
});

// The Swift side decodes this file (macos/Tests/SqueakMacCoreTests/Fixtures/room-v3/work-cards.json), so it is produced by the
// real builder. `UPDATE_FIXTURES=1 npx vitest run src/native/room-work-card.test.ts` rewrites it; otherwise it must match.
describe("work-cards fixture", () => {
  const owner = { kind: "person" as const, id: "owner", name: "Sibhi" };
  const mk = (id: string, over: Partial<RoomTask>, extra: Partial<CardIn>): RoomTaskItem => {
    const t = task({ id, messageId: `post-${id}`, ...over });
    const card: WorkCard = build({
      task: t,
      askedBy: owner,
      duck: { duckId: "duck-pip", name: "Pip", sessionId: "session-pip" },
      steps: {
        stepCount: 4,
        files: [
          { path: "Footer.swift", edited: true },
          { path: "Tokens.swift", edited: false },
        ],
        startedAt: T0 + 1000,
      },
      version: 1,
      ...extra,
    });
    return {
      ...t,
      owner: { duckId: "duck-pip", name: "Pip", sessionId: "session-pip" },
      open: { sessionId: "session-pip", turnId: "turn-1" },
      card,
    };
  };
  const pr = (state: "open" | "merged") => ({ number: 214, url: "https://github.com/example/squeak/pull/214", state });
  /** Spec 30: a split Task's one card: three sub-Tasks, one working, one asking (approval), one done. */
  function splitParent(): RoomTaskItem {
    const kid = (id: string, title: string, over: Partial<RoomTask>, extra: Partial<CardIn>) => {
      const t = task({ id, messageId: "post-split", title, parentTaskId: "split", ...over });
      return {
        task: t,
        card: build({
          task: t,
          askedBy: owner,
          duck: { duckId: `duck-${id}`, name: `Duck ${id}`, sessionId: `session-${id}` },
          steps: { stepCount: 3, files: [{ path: `${id}.swift`, edited: true }], startedAt: T0 + 1000 },
          version: 0,
          ...extra,
        }),
      };
    };
    const children = [
      kid(
        "k1",
        "Fix the badge colours",
        {},
        { steps: { stepCount: 5, running: "Run swift test", files: [], startedAt: T0 + 1000 } },
      ),
      kid(
        "k2",
        "Tidy the settings screen",
        {},
        { request: { kind: "approval", requestId: "req-split", text: "Run a command", command: "swift test" } },
      ),
      kid("k3", "Move billing to the new api", { state: "done" }, { pr: pr("merged") }),
    ];
    const parent = task({
      id: "split",
      messageId: "post-split",
      title: "Billing, badge and settings",
      state: "waiting",
    });
    parent.split = { children: ["k1", "k2", "k3"], at: T0 };
    return { ...parent, card: buildSplitCard({ task: parent, askedBy: owner, children, version: 1 }) };
  }
  // The daemon's one list of buttons (`taskActionsOf`) rides on the item and its card, as `RoomTasks.item` sends it.
  const withActions = (i: RoomTaskItem): RoomTaskItem => {
    const actions = taskActionsOf(i, i.state, i.card?.moment);
    return { ...i, actions, ...(i.card ? { card: { ...i.card, actions } } : {}) };
  };
  const items: RoomTaskItem[] = [
    mk(
      "working",
      {},
      {
        steps: {
          stepCount: 6,
          running: "Run swift test",
          files: [{ path: "Footer.swift", edited: true }],
          startedAt: T0 + 1000,
        },
      },
    ),
    mk("waiting", { paused: { at: T0 + 5000 } }, {}),
    mk(
      "asking-question",
      {},
      {
        request: {
          kind: "question",
          requestId: "req-q",
          text: "Merge now or wait for #214?",
          options: ["Merge now", "Wait for #214"],
        },
      },
    ),
    mk(
      "asking-approval",
      {},
      {
        request: { kind: "approval", requestId: "req-a", text: "Run a command", command: "scripts/notarise.sh 0.2.55" },
      },
    ),
    mk(
      "result-open-pr",
      { state: "done", summary: "The footer fits at every width." },
      {
        pr: pr("open"),
        diffstat: { files: 3, added: 40, removed: 9 },
        tests: { passed: 42, failed: 0, label: "swift test" },
        artifacts: [
          {
            id: "a1b2c3d4e5f60718",
            kind: "canvas",
            title: "Footer options",
            openPath: "/Users/sam/app/canvases/footer-options.canvas",
          },
          {
            id: "0718a1b2c3d4e5f6",
            kind: "screenshot",
            title: "footer-640",
            openPath: "/Users/sam/app/shots/footer-640.png",
          },
        ],
      },
    ),
    mk(
      "result-merged",
      {
        state: "done",
        summary: "Merged and released.",
        decisions: [{ kind: "ship", choice: "Merge", by: { id: "owner", name: "Sibhi" }, at: T0 + 50_000 }],
      },
      { pr: pr("merged") },
    ),
    mk(
      "failure",
      { failures: 3, needsYou: { reason: "Publishing the appcast", at: T0 + 55_000 } },
      {
        errorText: "gh: 401 Bad credentials",
        steps: { stepCount: 5, files: [], startedAt: T0 + 1000, failedStep: "Run publish.sh" },
      },
    ),
    splitParent(),
  ].map(withActions);
  const file = path.join(process.cwd(), "macos/Tests/SqueakMacCoreTests/Fixtures/room-v3/work-cards.json");

  it("matches the checked-in file the Mac decodes", () => {
    const text = `${JSON.stringify(items, null, 2)}\n`;
    if (process.env.UPDATE_FIXTURES === "1") {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    }
    expect(fs.readFileSync(file, "utf8")).toBe(text);
    expect(items.map((i) => i.card!.status)).toEqual([
      "working",
      "waiting",
      "asking",
      "asking",
      "done",
      "done",
      "failed",
      "asking",
    ]);
    const split = items[7]!.card!;
    expect(split.children).toHaveLength(3);
    expect(split.moment).toMatchObject({ kind: "approval", taskId: "k2" });
    expect(items[5]!.card).toMatchObject({ outcome: "PR #214 merged" });
    expect(items[4]!.card!.moment).toMatchObject({
      kind: "result",
      artifacts: [{ kind: "canvas" }, { kind: "screenshot" }],
    });
    // no files: the field is absent, not an empty list
    expect(JSON.stringify(items[5]!.card)).not.toContain("artifacts");
  });
});

describe("cardTitle", () => {
  // Real case: pond abhishri-engine, chat "Standardize Interfaces", first turn text "A".
  it("outside work named by a one-letter answer takes the chat's title", () => {
    expect(cardTitle({ title: "A", text: "A", sessionTitle: "Standardize Interfaces", outside: true })).toBe(
      "Standardize Interfaces",
    );
  });
  it("outside work never takes an answer over a real chat title, and keeps a real prompt title without one", () => {
    expect(cardTitle({ title: "A", text: "A", sessionTitle: "New chat", outside: true })).toBe("A");
    expect(cardTitle({ title: "Fix the footer cutoff", text: "Fix the footer cutoff.", outside: true })).toBe(
      "Fix the footer cutoff",
    );
  });
  it("a Room request keeps its meaningful title; an answer-only one yields to the chat title", () => {
    expect(cardTitle({ title: "Fix the footer", text: "x", sessionTitle: "Other name" })).toBe("Fix the footer");
    expect(cardTitle({ title: "A", text: "A", sessionTitle: "Standardize Interfaces" })).toBe("Standardize Interfaces");
  });
  it("buildWorkCard draws the chosen title", () => {
    const i = input({ task: task({ title: "A", text: "A" }), sessionTitle: "Standardize Interfaces", outside: true });
    expect(build(i).title).toBe("Standardize Interfaces");
  });
});

// Phase B1: a settled card reads as a chat message, so the daemon sends its words and only the stats it knows.
describe("outcome text and clean stats (B1)", () => {
  const done = (over: Partial<RoomTask> = {}, extra: Partial<CardIn> = {}) =>
    build(input({ task: task({ state: "done", ...over }), ...extra }));

  it("outcomeText is the first sentence of the summary, plain, capped", () => {
    expect(done({ summary: "The footer fits at every width. I also tidied Tokens." }).outcomeText).toBe(
      "The footer fits at every width.",
    );
    expect(done({ summary: "**Fixed** the `footer` in [Footer.swift](http://x/y). More." }).outcomeText).toBe(
      "Fixed the footer in Footer.swift.",
    );
    expect(done({ result: "Shipped v1.2 today" }).outcomeText).toBe("Shipped v1.2 today");
    const long = done({ summary: "word ".repeat(100) }).outcomeText!;
    expect(long.length).toBe(OUTCOME_TEXT_MAX);
    expect(long.endsWith("…")).toBe(true);
  });

  it("outcomeText is absent without words and on open or failed cards", () => {
    expect("outcomeText" in done({ summary: "  " })).toBe(false);
    expect(outcomeSentence(undefined)).toBeUndefined();
    expect("outcomeText" in build(input())).toBe(false);
    expect("outcomeText" in build(input({ task: task({ state: "dropped", summary: "x." }) }))).toBe(false);
  });

  it("never says X asked X: a Duck that asked itself names no asker", () => {
    const byId = done(
      {},
      { askedBy: { kind: "duck", id: "d1", name: "Pebble" }, duck: { duckId: "d1", name: "Pebble", sessionId: "s1" } },
    );
    expect(byId.askedBy).toEqual({ kind: "duck", id: "d1", name: "" });
    const byName = done(
      {},
      { askedBy: { kind: "person", id: "x", name: "pebble" }, duck: { duckId: "d9", name: "Pebble", sessionId: "s1" } },
    );
    expect(byName.askedBy.name).toBe("");
    expect(done().askedBy.name).toBe("Sibhi");
  });

  it("durationMs only when the Task ended and took time", () => {
    const steps = { stepCount: 1, files: [], startedAt: T0 + 1000 };
    expect(done({ updatedAt: T0 + 61_000 }, { steps }).durationMs).toBe(60_000);
    const zero = done({ updatedAt: T0 + 1000 }, { steps });
    expect("durationMs" in zero).toBe(false);
    expect(zero.endedAt).toBe(T0 + 1000);
    expect("durationMs" in build(input())).toBe(false);
  });
});
