// Scan test: no test may run a machine-changing binary for real, or name the owner's real support folder.
// The runtime guard (safety-guard.ts) catches these when they execute; this catches them in review, before a run.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const src = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

/** Test files (relative to src/) allowed to contain a pattern, and why. */
const RUNS_BINARY_ALLOWED: Record<string, string> = {
  "test-support/safety-guard.test.ts": "asserts the guard refuses each of these calls",
  "test-support/test-safety-scan.test.ts": "holds the patterns",
};
const REAL_SUPPORT_PATH_ALLOWED: Record<string, string> = {
  "test-support/safety-guard.test.ts": "builds the real path to prove the guard refuses writes to it",
  "test-support/test-safety-scan.test.ts": "holds the pattern",
  "squeak/paths.test.ts": "pure path computation against a made-up home, writes nothing",
};

function testFiles(dir = src): string[] {
  return fs.readdirSync(dir, { recursive: true, encoding: "utf8" }).flatMap((name) => {
    const full = path.join(dir, name);
    return name.endsWith(".test.ts") && !name.includes("node_modules") && fs.statSync(full).isFile()
      ? [path.relative(src, full)]
      : [];
  });
}

const files = testFiles();
const read = (file: string) => fs.readFileSync(path.join(src, file), "utf8");

// A call into node:child_process whose first argument names a machine-changing binary.
const RUNS_BINARY =
  /\b(?:execFile|execFileSync|spawn|spawnSync|exec|execSync)\(\s*["'`][^"'`]*\b(?:pmset|launchctl|caffeinate|osascript|networksetup|systemsetup|sudo)\b/;
const MOCKS_CHILD_PROCESS = /vi\.mock\(\s*["'](?:node:)?child_process["']/;
const REAL_SUPPORT_PATH =
  /Library\/Application Support\/(?:squeak|Squeak Mac)\b|"Application Support",\s*"(?:squeak|Squeak Mac)"/;

describe("test safety scan", () => {
  it("scans the tests", () => {
    expect(files.length).toBeGreaterThan(300);
  });

  it("no test runs pmset, launchctl, caffeinate, osascript or networksetup for real", () => {
    const offenders = files.filter(
      (file) => !(file in RUNS_BINARY_ALLOWED) && RUNS_BINARY.test(read(file)) && !MOCKS_CHILD_PROCESS.test(read(file)),
    );
    expect(offenders, "inject a runner or vi.mock('node:child_process'); see docs/agents/testing.md").toEqual([]);
  });

  it("no test names the real Library/Application Support/squeak folder", () => {
    const offenders = files.filter(
      (file) => !(file in REAL_SUPPORT_PATH_ALLOWED) && REAL_SUPPORT_PATH.test(read(file)),
    );
    expect(offenders, "use a temp dir; see docs/agents/testing.md").toEqual([]);
  });

  it("every allow-list entry still exists and still needs its entry", () => {
    for (const file of Object.keys(RUNS_BINARY_ALLOWED)) expect(files, file).toContain(file);
    for (const file of Object.keys(REAL_SUPPORT_PATH_ALLOWED)) expect(files, file).toContain(file);
    for (const file of ["squeak/paths.test.ts"]) expect(REAL_SUPPORT_PATH.test(read(file)), file).toBe(true);
  });

  it("the patterns catch what they are for", () => {
    expect(RUNS_BINARY.test('execFile("/usr/bin/pmset", ["-g"])')).toBe(true);
    expect(RUNS_BINARY.test("spawn('caffeinate', [])")).toBe(true);
    expect(RUNS_BINARY.test('run("/usr/bin/pmset", ["-g"])')).toBe(false);
    expect(REAL_SUPPORT_PATH.test("~/Library/Application Support/squeak/.env")).toBe(true);
    expect(REAL_SUPPORT_PATH.test("Library/Application Support/Squeak Mac/x")).toBe(true);
    expect(REAL_SUPPORT_PATH.test("Library/Application Support/com.conductor.app")).toBe(false);
  });
});
