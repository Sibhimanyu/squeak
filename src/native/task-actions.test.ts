import { describe, expect, it } from "vitest";

import { taskActionsOf, type TaskActionFacts } from "./task-actions.js";
import type { WorkMoment } from "./room-work-card.js";

const base: TaskActionFacts = { title: "Fix it", discussion: [] };
const ids = (...a: Parameters<typeof taskActionsOf>) => taskActionsOf(...a).map((x) => x.id);
const handed = { sessionId: "s1", title: "Pip", newThread: false };

describe("taskActionsOf", () => {
  it("a queued Task can be re-routed, paused or dropped", () => {
    expect(ids(base, "waiting")).toEqual(["reroute", "pause", "drop"]);
  });

  it("a working Task can be paused or dropped", () => {
    expect(ids({ ...base, handedTo: handed }, "working")).toEqual(["pause", "drop"]);
  });

  it("a paused Task (waiting or working) offers Resume, not Pause", () => {
    expect(ids({ ...base, paused: { at: 1 } }, "waiting")).toEqual(["reroute", "resume", "drop"]);
    expect(ids({ ...base, paused: { at: 1 } }, "working")).toEqual(["resume", "drop"]);
  });

  it("a pause on an ended Task is ignored", () => {
    expect(ids({ ...base, paused: { at: 1 } }, "blocked")).toEqual(["drop"]);
  });

  it("a stopped Task offers Continue first and no Pause", () => {
    expect(ids({ ...base, stopped: { by: "Sam", at: 1 } }, "working")).toEqual(["continue", "drop"]);
  });

  it("a stop with no name does not hold the Task", () => {
    expect(ids({ ...base, stopped: { by: " ", at: 1 } }, "working")).toEqual(["pause", "drop"]);
  });

  it("a stop only holds a working Task", () => {
    expect(ids({ ...base, stopped: { by: "Sam", at: 1 } }, "waiting")).toEqual(["reroute", "pause", "drop"]);
  });

  it("a Task that needs a person (three failures) with a Duck offers Resume and Drop", () => {
    const t = { ...base, handedTo: handed, needsYou: { reason: "Failed 3 times", at: 1 } };
    expect(ids(t, "blocked")).toEqual(["resume", "drop"]);
    expect(ids({ ...base, needsYou: t.needsYou }, "blocked")).toEqual(["drop"]);
    expect(ids({ ...t, needsYou: { reason: " ", at: 1 } }, "blocked")).toEqual(["drop"]);
  });

  it("a plan waiting for approval offers Approve plan (owner) before Pause", () => {
    const a = taskActionsOf({ ...base, plan: { state: "proposed" } }, "working");
    expect(a.map((x) => x.id)).toEqual(["approve-plan", "pause", "drop"]);
    expect(a[0]).toEqual({ id: "approve-plan", label: "Approve plan", order: 30, who: "owner" });
    expect(ids({ ...base, plan: { state: "approved" } }, "working")).toEqual(["pause", "drop"]);
  });

  it("a Member's Task waiting for the Owner's approval offers Approve, Re-route and Drop", () => {
    const actions = taskActionsOf({ ...base, approval: { by: "m1", name: "Ana" } }, "waiting");
    expect(actions.map((x) => [x.id, x.who])).toEqual([
      ["approve", "owner"],
      ["reroute", "owner"],
      ["drop", "anyone"],
    ]);
  });

  it("a Suggested Task offers Go and Drop, New Duck only when Go names a Duck", () => {
    const s = { ...base, proposed: true };
    expect(ids(s, "waiting")).toEqual(["go", "drop"]);
    const named = { ...s, suggestion: { sessionId: "s", title: "Pip", reason: "", pitch: "", state: "idle" as const } };
    const a = taskActionsOf(named, "waiting");
    expect(a.map((x) => x.id)).toEqual(["go", "new-duck", "drop"]);
    expect(a.map((x) => x.who)).toEqual(["owner", "owner", "anyone"]);
    expect(a.map((x) => x.label)).toEqual(["Go", "New Duck", "Drop"]);
  });

  it("a result with an open PR offers Ship it (owner) and Ask for changes; a done Task cannot be dropped", () => {
    const moment: WorkMoment = { kind: "result", pr: { number: 7, url: "u", state: "open" } };
    const a = taskActionsOf({ ...base, handedTo: handed }, "done", moment);
    expect(a).toEqual([
      { id: "ship", label: "Ship it", order: 70, who: "owner" },
      { id: "changes", label: "Ask for changes", order: 80, who: "anyone" },
    ]);
  });

  it("a result with no PR offers only Ask for changes", () => {
    expect(ids(base, "done", { kind: "result" })).toEqual(["changes"]);
  });

  it("a merged, closed or shipped result offers nothing", () => {
    for (const moment of [
      { kind: "result", pr: { number: 7, url: "u", state: "merged" } },
      { kind: "result", pr: { number: 7, url: "u", state: "closed" } },
      { kind: "result", pr: { number: 7, url: "u", state: "open" }, shipped: { kind: "ship" } },
    ] as unknown as WorkMoment[])
      expect(ids(base, "done", moment)).toEqual([]);
  });

  it("a failure offers Retry and Drop", () => {
    const moment: WorkMoment = { kind: "failure", title: "t", detail: "d" };
    const a = taskActionsOf({ ...base, handedTo: handed }, "blocked", moment);
    expect(a.map((x) => x.id)).toEqual(["retry", "drop"]);
    expect(a[0]).toEqual({ id: "retry", label: "Retry", order: 90, who: "anyone" });
  });

  it("a dropped Task offers nothing", () => {
    expect(ids({ ...base, paused: { at: 1 } }, "dropped")).toEqual([]);
  });

  it("is ordered and deterministic", () => {
    const t = { ...base, handedTo: handed, plan: { state: "proposed" as const } };
    const m: WorkMoment = { kind: "failure", title: "t", detail: "d" };
    const a = taskActionsOf(t, "working", m);
    expect(a).toEqual(taskActionsOf(t, "working", m));
    expect(a.map((x) => x.order)).toEqual([...a.map((x) => x.order)].sort((x, y) => x - y));
  });
});
