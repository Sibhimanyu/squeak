import { describe, expect, it } from "vitest";

import { Git, type GitRunner, type RawRun } from "./git.js";

function fake(r: Partial<RawRun>, seen: Parameters<GitRunner>[] = []): Git {
  return new Git(async (...a) => {
    seen.push(a);
    return { code: 0, stdout: "", stderr: "", killed: false, ...r };
  });
}

describe("Git.run", () => {
  it("reports a timeout as ETIMEDOUT", async () => {
    const git = fake({ code: 1, killed: true });
    expect(await git.run("/x", ["status"], { timeout: 1 })).toEqual({
      ok: false,
      stdout: "",
      stderr: "",
      code: "ETIMEDOUT",
    });
  });

  it("reports a non-zero exit with its code", async () => {
    const r = await fake({ code: 128, stderr: "fatal" }).run("/x", ["status"]);
    expect(r).toMatchObject({ ok: false, code: 128, stderr: "fatal" });
  });

  it("reports a missing git with the spawn error code", async () => {
    expect(await fake({ code: "ENOENT" }).run("/x", ["status"])).toMatchObject({ ok: false, code: "ENOENT" });
  });

  it("returns stdout untrimmed on success and passes cwd, args and the default timeout", async () => {
    const seen: Parameters<GitRunner>[] = [];
    const r = await fake({ stdout: "main\n" }, seen).run("/repo", ["rev-parse", "HEAD"]);
    expect(r).toEqual({ ok: true, stdout: "main\n", stderr: "", code: 0 });
    expect(seen[0]).toEqual(["git", ["rev-parse", "HEAD"], expect.objectContaining({ cwd: "/repo", timeout: 15_000 })]);
  });
});
