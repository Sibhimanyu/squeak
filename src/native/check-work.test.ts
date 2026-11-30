import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { CheckWorkCache, detectCheckWork, CHECK_WORK_FOUND, CHECK_WORK_NONE } from "./check-work.js";

function folder(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "check-work-"));
  for (const [name, body] of Object.entries(files)) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  }
  return dir;
}
const pkg = (scripts: Record<string, string>): string => JSON.stringify({ name: "x", scripts });

describe("detectCheckWork", () => {
  it("finds tests from a package.json test script", () => {
    const r = detectCheckWork(folder({ "package.json": pkg({ test: "vitest run" }) }));
    expect(r).toEqual({ found: ["tests"], line: CHECK_WORK_FOUND });
  });

  it("finds lint only (lint or typecheck script)", () => {
    expect(detectCheckWork(folder({ "package.json": pkg({ lint: "eslint ." }) }))).toEqual({
      found: ["lint"],
      line: CHECK_WORK_FOUND,
    });
    expect(detectCheckWork(folder({ "package.json": pkg({ typecheck: "tsc --noEmit" }) })).found).toEqual(["lint"]);
  });

  it("finds a run script only (dev or start script)", () => {
    expect(detectCheckWork(folder({ "package.json": pkg({ dev: "vite" }) }))).toEqual({
      found: ["run"],
      line: CHECK_WORK_FOUND,
    });
    expect(detectCheckWork(folder({ "package.json": pkg({ start: "node ." }) })).found).toEqual(["run"]);
  });

  it("a repo run script (settings or conductor.json) counts as a run script", () => {
    expect(detectCheckWork(folder({ "README.md": "hi" }), { runScript: "npm run dev" })).toEqual({
      found: ["run"],
      line: CHECK_WORK_FOUND,
    });
    expect(detectCheckWork(folder({ "README.md": "hi" }), { runScript: "   " }).found).toEqual([]);
  });

  it("finds nothing: No tests found", () => {
    expect(detectCheckWork(folder({ "README.md": "hi" }))).toEqual({ found: [], line: CHECK_WORK_NONE });
    expect(CHECK_WORK_NONE).toBe("No tests found");
    expect(CHECK_WORK_FOUND).toBe("Ducks can check their work here");
  });

  it("npm's placeholder test script is no tests", () => {
    const r = detectCheckWork(folder({ "package.json": pkg({ test: 'echo "Error: no test specified" && exit 1' }) }));
    expect(r).toEqual({ found: [], line: CHECK_WORK_NONE });
  });

  it("an unreadable or malformed package.json is no scripts", () => {
    expect(detectCheckWork(folder({ "package.json": "{nope" })).found).toEqual([]);
    expect(detectCheckWork("/definitely/not/here").found).toEqual([]);
  });

  it("reads Makefile targets", () => {
    expect(detectCheckWork(folder({ Makefile: "build:\n\tcc x\n\ntest:\n\t./t\n" })).found).toEqual(["tests"]);
    expect(detectCheckWork(folder({ Makefile: "lint:\n\tfmt\n" })).found).toEqual(["lint"]);
    expect(detectCheckWork(folder({ Makefile: "# test:\nbuild:\n\tx\n" })).found).toEqual([]);
  });

  it("recognises common test setups", () => {
    expect(detectCheckWork(folder({ "pyproject.toml": "[tool.pytest.ini_options]\n" })).found).toEqual(["tests"]);
    expect(detectCheckWork(folder({ "pytest.ini": "" })).found).toEqual(["tests"]);
    expect(detectCheckWork(folder({ "tox.ini": "" })).found).toEqual(["tests"]);
    expect(detectCheckWork(folder({ "Cargo.toml": "[package]\n" })).found).toEqual(["tests"]);
    expect(detectCheckWork(folder({ "go.mod": "module x\n", "a/a_test.go": "package a" })).found).toEqual(["tests"]);
    expect(detectCheckWork(folder({ "go.mod": "module x\n", "a/a.go": "package a" })).found).toEqual([]);
    expect(detectCheckWork(folder({ "Package.swift": "//", "Tests/XTests/a.swift": "" })).found).toEqual(["tests"]);
    expect(detectCheckWork(folder({ "Package.swift": "//" })).found).toEqual([]);
    expect(detectCheckWork(folder({ "tests/a.txt": "" })).found).toEqual(["tests"]);
    expect(detectCheckWork(folder({ "test/a.txt": "" })).found).toEqual(["tests"]);
  });

  it("recognises common lint configs", () => {
    for (const f of ["eslint.config.js", ".eslintrc.json", "ruff.toml", ".swiftlint.yml", ".golangci.yml"]) {
      expect(detectCheckWork(folder({ [f]: "" })).found, f).toEqual(["lint"]);
    }
  });

  it("lists tests, lint and run together in a fixed order", () => {
    const r = detectCheckWork(folder({ "package.json": pkg({ dev: "x", lint: "y", test: "z" }) }));
    expect(r.found).toEqual(["tests", "lint", "run"]);
  });
});

describe("CheckWorkCache", () => {
  it("scans a folder once per TTL, then again after it", () => {
    const dir = folder({ "package.json": pkg({ test: "vitest" }) });
    let now = 1000;
    const cache = new CheckWorkCache(60_000, () => now);
    expect(cache.get(dir).found).toEqual(["tests"]);
    fs.writeFileSync(path.join(dir, "package.json"), pkg({}));
    now += 59_000;
    expect(cache.get(dir).found).toEqual(["tests"]);
    now += 2_000;
    expect(cache.get(dir).found).toEqual([]);
  });

  it("a changed run script is a new answer at once", () => {
    const dir = folder({ "README.md": "" });
    const cache = new CheckWorkCache(60_000, () => 0);
    expect(cache.get(dir).found).toEqual([]);
    expect(cache.get(dir, "npm run dev").found).toEqual(["run"]);
  });

  it("calls the fallback run script only when it rescans, never on a hit", () => {
    const dir = folder({ "README.md": "" });
    let now = 0;
    let calls = 0;
    const fallback = (): string | null => {
      calls += 1;
      return "npm start";
    };
    const cache = new CheckWorkCache(60_000, () => now);
    expect(cache.get(dir, null, fallback).found).toEqual(["run"]);
    expect(cache.get(dir, null, fallback).found).toEqual(["run"]);
    expect(calls).toBe(1);
    now += 61_000;
    cache.get(dir, null, fallback);
    expect(calls).toBe(2);
    // An own run script wins and never reads the fallback.
    expect(cache.get(dir, "make run", fallback).found).toEqual(["run"]);
    expect(calls).toBe(2);
  });
});
