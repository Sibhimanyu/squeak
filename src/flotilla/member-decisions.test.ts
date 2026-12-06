// A Member's decision states: pending until the Owner's Mac answers on the Task document (a stamp by this account, or a
// refusal naming the key); failed stays failed; the store keeps 24 h and survives a restart.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { TaskError } from "../native/room-task-types.js";
import type { RoomTaskDoc } from "../shared/room-documents.js";
import { MEMBER_DECISIONS_LIFE_MS, MemberDecisionStore, settle, type MemberDecision } from "./member-decisions.js";
import { refusalWords } from "./room-sync.js";

const dec = (over: Partial<MemberDecision> = {}): MemberDecision => ({
  key: "k1",
  taskId: "t1",
  action: "answer",
  requestId: "r1",
  at: 10_000,
  state: "pending",
  ...over,
});

const doc = (over: Partial<RoomTaskDoc> = {}, cardOver: Record<string, unknown> = {}): RoomTaskDoc =>
  ({
    v: 1,
    id: "t1",
    messageId: "p",
    title: "T",
    text: "T",
    state: "working",
    createdAt: 1,
    updatedAt: 2,
    card: {
      id: "t1",
      postId: "p",
      title: "T",
      askedBy: { kind: "person", id: "a", name: "A" },
      duck: { duckId: "d", name: "Pip", sessionId: "" },
      status: "asking",
      stepCount: 0,
      files: [],
      startedAt: 1,
      decisions: [],
      version: 1,
      settled: false,
      ...cardOver,
    },
    ...over,
  }) as RoomTaskDoc;

describe("settle", () => {
  it("is pending until the document says otherwise", () => {
    expect(settle(dec(), doc(), "me")).toEqual({ state: "pending" });
    expect(settle(dec(), undefined, "me")).toEqual({ state: "pending" });
    // someone else's stamp, or the same kind from before the decision, is not the answer
    const stamps = [
      { kind: "answer", choice: "A", by: { id: "other", name: "O" }, at: 20_000 },
      { kind: "allow", choice: "", by: { id: "me", name: "Me" }, at: 20_000 },
      { kind: "answer", choice: "A", by: { id: "me", name: "Me" }, at: 1_000 },
    ];
    expect(settle(dec({ at: 1_000_000 }), doc({}, { decisions: stamps }), "me")).toEqual({ state: "pending" });
  });

  it("is applied when the card carries this account's stamp of the same kind at or after the decision", () => {
    const stamp = { kind: "answer", choice: "3000", by: { id: "me", name: "Me" }, at: 10_000 };
    expect(settle(dec(), doc({}, { decisions: [stamp] }), "me")).toEqual({ state: "applied" });
    // the request's own stamp counts too
    const m = {
      kind: "question",
      requestId: "r1",
      text: "?",
      options: [],
      freeText: false,
      answered: { ...stamp, at: 12_000 },
    };
    expect(settle(dec(), doc({}, { moment: m }), "me")).toEqual({ state: "applied" });
    const shipped = { kind: "result", shipped: { kind: "ship", choice: "", by: { id: "me", name: "Me" }, at: 12_000 } };
    expect(
      settle(
        { key: "k1", taskId: "t1", action: "ship", at: 10_000, state: "pending" },
        doc({}, { moment: shipped }),
        "me",
      ),
    ).toEqual({
      state: "applied",
    });
  });

  it("is refused, with the reason, when the Task's refusals name the key", () => {
    const refusals = [
      { key: "k1", by: { id: "me", name: "Me" }, action: "answer", reason: "Already answered by Sibhi", at: 11_000 },
    ];
    expect(settle(dec(), doc({ refusals }), "me")).toEqual({ state: "refused", line: "Already answered by Sibhi" });
    expect(settle(dec({ key: "other" }), doc({ refusals }), "me")).toEqual({ state: "pending" });
  });

  it("keeps a failed decision failed and a settled one as it is", () => {
    const failed = dec({ state: "failed", line: "Couldn't send. Try again." });
    expect(
      settle(
        failed,
        doc({ refusals: [{ key: "k1", by: { id: "me", name: "M" }, action: "answer", reason: "x", at: 1 }] }),
        "me",
      ),
    ).toEqual({
      state: "failed",
      line: "Couldn't send. Try again.",
    });
    expect(settle(dec({ state: "applied" }), doc(), "me")).toEqual({ state: "applied" });
  });
});

describe("MemberDecisionStore", () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  });

  it("persists, replaces a decision with the same key, updates state, and forgets a Pond", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "member-decisions-"));
    dirs.push(dir);
    const file = path.join(dir, "flotilla", "member-decisions.json");
    const clock = { now: 50_000 };
    const a = new MemberDecisionStore(file, () => clock.now);
    a.put("pond", dec({ at: 40_000 }));
    a.put("pond", dec({ key: "k2", at: 41_000 }));
    a.put("pond", dec({ at: 42_000, state: "failed", line: "Couldn't send. Try again." }));
    expect(a.list("pond").map((d) => [d.key, d.state])).toEqual([
      ["k2", "pending"],
      ["k1", "failed"],
    ]);
    expect(a.update("pond", "k2", { state: "refused", line: "No" })).toBe(true);
    expect(a.update("pond", "k2", { state: "refused", line: "No" })).toBe(false);
    // a restart reads it back
    const b = new MemberDecisionStore(file, () => clock.now);
    expect(b.list("pond").find((d) => d.key === "k2")).toMatchObject({ state: "refused", line: "No" });
    // leaving the Pond forgets them for good
    new MemberDecisionStore(file, () => clock.now).forget("pond");
    expect(new MemberDecisionStore(file, () => clock.now).list("pond")).toEqual([]);
    // and 24 h later they are gone anyway
    b.put("pond", dec({ key: "k9", at: clock.now }));
    clock.now += MEMBER_DECISIONS_LIFE_MS + 1;
    expect(b.list("pond")).toEqual([]);
  });
});

describe("refusalWords", () => {
  it("names who already answered (never the Member themselves), the withdrawn question, or the rule's own sentence", () => {
    const task = {
      decisions: [{ kind: "answer", choice: "A", by: { id: "owner", name: "Sibhi" }, at: 5 }],
    } as never;
    expect(refusalWords(new TaskError("That was already answered.", 409), task, "me")).toBe(
      "Already answered by Sibhi",
    );
    expect(refusalWords(new TaskError("That was already answered.", 409), task, "owner")).toBe("Already answered");
    expect(refusalWords(new TaskError("No such question for this task.", 404), task, "me")).toBe(
      "That question was withdrawn",
    );
    expect(refusalWords(new TaskError("That task was dropped.", 409), task, "me")).toBe("That task was dropped");
  });
});
