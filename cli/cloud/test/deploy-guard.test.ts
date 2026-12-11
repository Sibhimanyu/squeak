// The deploy guard: an older or dirty tree can never overwrite a newer deploy. Runs the real script against throwaway repos.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const GUARD = join(dirname(fileURLToPath(import.meta.url)), "..", "deploy-guard.sh");
const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) =>
  spawnSync("git", ["-c", "user.name=T", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });

/** A bare "origin" with branch cli/squeak-cli at one commit, and a clone of it. */
function world() {
  const root = mkdtempSync(join(tmpdir(), "squeak-guard-"));
  made.push(root);
  const origin = join(root, "origin.git");
  const work = join(root, "work");
  git(root, "init", "-q", "--bare", "-b", "cli/squeak-cli", origin);
  git(root, "clone", "-q", origin, work);
  writeFileSync(join(work, "a.txt"), "1");
  git(work, "add", "-A");
  git(work, "commit", "-q", "-m", "one");
  git(work, "push", "-q", "origin", "HEAD:cli/squeak-cli");
  git(work, "fetch", "-q", "origin");
  return { work };
}

const guard = (cwd: string) =>
  spawnSync("bash", ["-c", `. "${GUARD}"; deploy_guard`], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, SQUEAK_DEPLOY_NO_FETCH: "1" },
  });

describe("the deploy guard", () => {
  it("lets a clean tree at, or ahead of, origin/cli/squeak-cli deploy", () => {
    const { work } = world();
    expect(guard(work).status).toBe(0);
    writeFileSync(join(work, "b.txt"), "2");
    git(work, "add", "-A");
    git(work, "commit", "-q", "-m", "two");
    expect(guard(work).status).toBe(0);
  });

  it("refuses a tree with uncommitted changes", () => {
    const { work } = world();
    writeFileSync(join(work, "a.txt"), "changed");
    const r = guard(work);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("uncommitted changes");
  });

  it("refuses an older tree that does not contain origin/cli/squeak-cli", () => {
    const { work } = world();
    git(work, "checkout", "-q", "-b", "old");
    writeFileSync(join(work, "c.txt"), "x");
    git(work, "add", "-A");
    git(work, "commit", "-q", "-m", "elsewhere");
    git(work, "push", "-q", "origin", "HEAD:cli/squeak-cli", "--force");
    git(work, "fetch", "-q", "origin");
    git(work, "checkout", "-q", "HEAD~1");
    const r = guard(work);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("does not contain origin/cli/squeak-cli");
  });
});
