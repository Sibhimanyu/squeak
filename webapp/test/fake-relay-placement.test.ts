// Guards that the in-memory fake relay stays test-only: it lives in webapp/test and nothing in webapp/src may import it.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const srcDir = join(import.meta.dirname, "..", "src");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sourceFiles(path) : /\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("fake relay placement", () => {
  it("is not shipped under webapp/src", () => {
    expect(existsSync(join(srcDir, "relay", "fake.ts"))).toBe(false);
  });

  it("is not imported by production code", () => {
    const offenders = sourceFiles(srcDir).filter((f) => /fake-relay|relay\/fake/.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });
});
