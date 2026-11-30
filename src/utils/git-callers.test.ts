// Scans fleet/ and flotilla/ so no file there spawns `git` itself again: every git call goes through utils/git.ts.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(import.meta.dirname, "..");

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return p.endsWith(".ts") && !p.endsWith(".test.ts") ? [p] : [];
  });
}

describe("git callers", () => {
  it.each(["fleet", "flotilla"])("src/%s spawns git only through utils/git.ts", (folder) => {
    const direct = /\b\w*(?:execFile|spawn)\w*\s*\(\s*["']git["']/i;
    const offenders = sources(path.join(SRC, folder)).filter((f) => direct.test(fs.readFileSync(f, "utf8")));
    expect(offenders.map((f) => path.relative(SRC, f))).toEqual([]);
  });
});
