import { describe, expect, it } from "vitest";

import { milestonesOfCommand } from "./room-milestones.js";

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
