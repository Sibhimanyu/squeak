import { describe, expect, it } from "vitest";

import {
  cardOf,
  headlineOf,
  milestoneLine,
  milestonesOfCommand,
  nextLine,
  samePlan,
  stepLine,
  usableLine,
} from "./room-milestones.js";
import { check } from "./room-voice.js";

const m = (command: string) => milestonesOfCommand(command, "main");

describe("milestonesOfCommand (spec 29)", () => {
  it("a merged pull request, with its number when the command names one", () => {
    expect(m("gh pr merge 812 --squash --delete-branch")).toEqual([{ kind: "merge", pr: "812" }]);
    expect(m("gh pr merge https://github.com/o/r/pull/77 --merge")).toEqual([{ kind: "merge", pr: "77" }]);
    expect(m("gh pr merge --squash")).toEqual([{ kind: "merge" }]);
  });

  it("--auto only queues a merge: not a Milestone yet", () => {
    expect(m("gh pr merge 5 --auto --squash")).toEqual([]);
  });

  it("a push to the default branch, not to another branch", () => {
    expect(m("git push origin main")).toEqual([{ kind: "push" }]);
    expect(m("git push origin HEAD:main")).toEqual([{ kind: "push" }]);
    expect(m("cd app && git -C . push -u origin main")).toEqual([{ kind: "push" }]);
    expect(m("git push origin feat/login")).toEqual([]);
    expect(m("git push")).toEqual([]);
    expect(milestonesOfCommand("git push origin trunk", "trunk")).toEqual([{ kind: "push" }]);
  });

  it("a release: a version tag, a pushed tag, or a GitHub release; a tag made and pushed is one", () => {
    expect(m("git tag v2.39.0")).toEqual([{ kind: "release", tag: "v2.39.0" }]);
    expect(m('git tag -a v2.39.0 -m "Mac 2.39.0"')).toEqual([{ kind: "release", tag: "v2.39.0" }]);
    expect(m("git tag v1.2.0 && git push origin v1.2.0")).toEqual([{ kind: "release", tag: "v1.2.0" }]);
    expect(m("gh release create v3.0.0 --notes done")).toEqual([{ kind: "release", tag: "v3.0.0" }]);
    expect(m("git tag -l")).toEqual([]);
    expect(m("git tag -d v1.0.0")).toEqual([]);
    expect(m("git tag backup-before-merge")).toEqual([]);
  });

  it("reads a command Codex wraps in a shell", () => {
    expect(m(`/bin/zsh -lc "gh pr merge 9 --squash"`)).toEqual([{ kind: "merge", pr: "9" }]);
  });

  it("ordinary commands are none", () => {
    expect(m("npm test && git status")).toEqual([]);
    expect(m("git push --dry-run origin main")).toEqual([]);
  });
});

describe("Milestone wording", () => {
  it("every fixed line passes the Room voice check", () => {
    for (const line of [
      milestoneLine({ kind: "merge", pr: "812" }),
      milestoneLine({ kind: "merge" }),
      milestoneLine({ kind: "push" }),
      milestoneLine({ kind: "release", tag: "v2.39.0" }),
      stepLine("PR 3b"),
      nextLine("Paired release"),
    ]) {
      expect(check(line).ok, line).toBe(true);
    }
  });

  it("a plan step that reads like code gets a plain line", () => {
    expect(stepLine("Edit src/native/room.ts")).toBe("A step of the plan is done");
    expect(nextLine("Edit src/native/room.ts")).toBe("Next: the next step of the plan");
  });

  it("a headline that reads like code falls back", () => {
    expect(headlineOf("fix room.ts please", "Cleo's work")).toBe("Cleo's work");
    expect(headlineOf("\n  Ship the milestones\nmore", "x")).toBe("Ship the milestones");
  });

  it("keeps a model's line only when it is one short clean line", () => {
    expect(usableLine("Merged the login work")).toBe("Merged the login work");
    expect(usableLine("Changed `room.ts`")).toBeNull();
    expect(usableLine("x".repeat(200))).toBeNull();
    expect(usableLine(null)).toBeNull();
  });

  it("plans are the same plan on a shared first step or half the steps", () => {
    expect(samePlan(["a", "b"], ["a", "b", "c"])).toBe(true);
    expect(samePlan(["a", "b"], ["x", "b", "y"])).toBe(true);
    expect(samePlan(["a", "b"], ["x", "y"])).toBe(false);
    expect(samePlan([], ["a"])).toBe(false);
  });
});

describe("cardOf", () => {
  const base = { headline: "Ship it", status: "In progress" as const };
  it("shows at most four points; Next takes one place; older Milestones fold into Details", () => {
    const five = ["1", "2", "3", "4", "5"];
    expect(cardOf({ ...base, milestones: five }).points).toEqual(["2", "3", "4", "5"]);
    const next = cardOf({ ...base, milestones: five, next: "Next: six" });
    expect(next.points).toEqual(["3", "4", "5", "Next: six"]);
    expect(next.details).toBe("1\n2\n3\n4\n5");
    expect(cardOf({ ...base, milestones: ["1"] }).details).toBeUndefined();
  });
});
