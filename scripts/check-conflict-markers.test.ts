import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SCRIPT = resolve(__dirname, "check-conflict-markers.sh");
const MARKER = "<<<<<<< ours\n";
// Every case spawns several real git processes; on a loaded Mac each one can take seconds.
const TIMEOUT = 60_000;
const CASE_TIMEOUT = 120_000;
vi.setConfig({ testTimeout: CASE_TIMEOUT, hookTimeout: CASE_TIMEOUT });

// The one-liner that was installed as a local hook on the owner's Mac. Kept as a fixture: it refuses any commit with
// no added/copied/modified file, because xargs runs nothing, exits 0, and the `if` reads that as "markers found".
const OLD_HOOK = `#!/bin/sh
fail() { echo "conflict markers" >&2; exit 1; }
if git diff --cached --name-only --diff-filter=ACM -z | xargs -0 -r git grep --cached -nIE '^(<<<<<<< |>>>>>>> )' --; then fail; fi
exit 0
`;

let repo: string;

function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8", timeout: TIMEOUT, stdio: ["ignore", "pipe", "pipe"] });
}

/** A git result: ok with output, or refused with the hook's stderr and stdout. */
function tryGit(...args: string[]): { ok: boolean; out: string } {
  try {
    return { ok: true, out: git(...args) };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string };
    return { ok: false, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  }
}

function runScript(...args: string[]): { ok: boolean; out: string } {
  try {
    const out = execFileSync("bash", [SCRIPT, ...args], { cwd: repo, encoding: "utf8", timeout: TIMEOUT, stdio: "pipe" });
    return { ok: true, out };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string };
    return { ok: false, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  }
}

function write(name: string, body: string): void {
  writeFileSync(join(repo, name), body);
}

/** Installs the script the way its header says: symlinked as the pre-commit hook. */
function installHook(): void {
  const hooks = join(repo, ".git", "hooks");
  mkdirSync(hooks, { recursive: true });
  const dest = join(hooks, "pre-commit");
  rmSync(dest, { force: true });
  symlinkSync(SCRIPT, dest);
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "markers-"));
  git("init", "-q");
  git("config", "user.name", "T");
  git("config", "user.email", "t@example.com");
  git("config", "commit.gpgsign", "false");
  write("seed.txt", "seed\n");
  git("add", "seed.txt");
  git("commit", "-q", "-m", "seed"); // before the hook exists
  installHook();
}, CASE_TIMEOUT);

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe("check-conflict-markers.sh as a pre-commit hook", () => {
  it("(a) passes a normal commit of a clean file", () => {
    write("a.txt", "fine\n");
    git("add", "a.txt");
    expect(tryGit("commit", "-q", "-m", "a").ok).toBe(true);
  });

  it("(b) refuses a staged marker and prints the match", () => {
    write("b.txt", `x\n${MARKER}`);
    git("add", "b.txt");
    const r = tryGit("commit", "-q", "-m", "b");
    expect(r.ok).toBe(false);
    expect(r.out).toContain("b.txt:2:<<<<<<< ours");
  });

  it("checks the staged contents, not the working tree", () => {
    write("s.txt", "clean\n");
    git("add", "s.txt");
    write("s.txt", MARKER); // unstaged edit only
    expect(tryGit("commit", "-q", "-m", "s").ok).toBe(true);
  });

  it("(c) passes a message-only amend (the reported bug)", () => {
    expect(tryGit("commit", "--amend", "-q", "-m", "new").ok).toBe(true);
  });

  it("(c) the old one-liner fails that same amend, proving the regression", () => {
    const dest = join(repo, ".git", "hooks", "pre-commit");
    rmSync(dest, { force: true });
    writeFileSync(dest, OLD_HOOK);
    chmodSync(dest, 0o755);
    const r = tryGit("commit", "--amend", "-q", "-m", "new");
    expect(r.ok).toBe(false);
    expect(r.out).toContain("conflict markers");
  });

  it("passes an --allow-empty commit", () => {
    expect(tryGit("commit", "--allow-empty", "-q", "-m", "empty").ok).toBe(true);
  });

  it("(d) passes a delete-only commit", () => {
    git("rm", "-q", "seed.txt");
    expect(tryGit("commit", "-q", "-m", "delete").ok).toBe(true);
  });

  it("(e) refuses a marker in a file whose name has a space", () => {
    write("my file.txt", MARKER);
    git("add", "my file.txt");
    const r = tryGit("commit", "-q", "-m", "space");
    expect(r.ok).toBe(false);
    expect(r.out).toContain("my file.txt:1:<<<<<<< ours");
  });

  it("refuses a marker in a file whose name has a newline", () => {
    write("odd\nname.txt", MARKER);
    git("add", "--", "odd\nname.txt");
    expect(tryGit("commit", "-q", "-m", "nl").ok).toBe(false);
  });

  it("does not treat a glob-looking name as a pattern", () => {
    write("[x].txt", "clean\n");
    write("x.txt", "clean\n");
    git("add", "--", "[x].txt", "x.txt");
    expect(tryGit("commit", "-q", "-m", "glob").ok).toBe(true);
  });

  it("--staged works when run directly", () => {
    write("d.txt", MARKER);
    git("add", "d.txt");
    expect(runScript("--staged").ok).toBe(false);
  });
});

describe("check-conflict-markers.sh default mode", () => {
  it("(f) still scans the whole tracked tree", () => {
    write("tracked.txt", MARKER);
    git("add", "tracked.txt");
    git("commit", "-q", "--no-verify", "-m", "t");
    const r = runScript();
    expect(r.ok).toBe(false);
    expect(r.out).toContain("tracked.txt:1:<<<<<<< ours");
  });

  it("(f) passes on a clean tree", () => {
    expect(runScript().ok).toBe(true);
  });
});
