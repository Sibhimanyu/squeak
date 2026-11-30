// Scans fleet/, flotilla/ and native/ so no file there spawns `git` itself again: every git call goes through utils/git.ts.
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

  // Named exclusions, each with its reason. Anything else in native/ goes through utils/git.ts.
  const NATIVE_EXCLUDED: Record<string, string> = {
    "native/checkpoints.ts": "writes the file list to git's stdin (`checkout-index --stdin`), which Git.run cannot do",
    "native/workspace-sources.ts":
      "calls an injectable Runner (tests pass their own); its default runner delegates `git` to utils/git.ts",
  };

  it("src/native spawns git only through utils/git.ts, outside the named exclusions", () => {
    const direct = /\b(?:\w*(?:execFile|spawn)\w*|run)\s*\(\s*["']git["']/i;
    const offenders = sources(path.join(SRC, "native"))
      .map((f) => path.relative(SRC, f))
      .filter((f) => !(f in NATIVE_EXCLUDED) && !f.endsWith(".test-fixture.ts")) // fixtures build real repos for tests
      .filter((f) => direct.test(fs.readFileSync(path.join(SRC, f), "utf8")));
    expect(offenders).toEqual([]);
  });
});
