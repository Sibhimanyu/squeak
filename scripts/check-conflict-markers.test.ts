import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SCRIPT = resolve(__dirname, "check-conflict-markers.sh");
const MARKER = "<<<<<<< ours\n";
// Every case spawns several real git processes; on a loaded Mac each one can take seconds.
const TIMEOUT = 60_000;
const CASE_TIMEOUT = 120_000;
vi.setConfig({ testTimeout: CASE_TIMEOUT, hookTimeout: CASE_TIMEOUT });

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

  it("(c) passes a message-only amend (the reported bug)", () => {
    expect(tryGit("commit", "--amend", "-q", "-m", "new").ok).toBe(true);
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
});
