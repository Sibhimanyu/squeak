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

  it("finds nothing: No tests found", () => {
    expect(detectCheckWork(folder({ "README.md": "hi" }))).toEqual({ found: [], line: CHECK_WORK_NONE });
    expect(CHECK_WORK_NONE).toBe("No tests found");
    expect(CHECK_WORK_FOUND).toBe("Ducks can check their work here");
  });

  it("reads Makefile targets", () => {
    expect(detectCheckWork(folder({ Makefile: "build:\n\tcc x\n\ntest:\n\t./t\n" })).found).toEqual(["tests"]);
    expect(detectCheckWork(folder({ Makefile: "lint:\n\tfmt\n" })).found).toEqual(["lint"]);
    expect(detectCheckWork(folder({ Makefile: "# test:\nbuild:\n\tx\n" })).found).toEqual([]);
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
});
