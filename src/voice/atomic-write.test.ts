// Scan test: the voice JSON stores write through src/utils/json-file.ts, never a hand-rolled temp-then-rename.
// Only the model-folder moves (natural-setup) and the WAV cache (natural-cache) may rename files themselves.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const dir = path.dirname(new URL(import.meta.url).pathname);
const files = fs
  .readdirSync(dir)
  .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
  .filter((name) => !name.startsWith("natural-setup") && !name.startsWith("natural-cache"));

describe("voice stores write atomically through json-file", () => {
  it("scans the voice sources", () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it("no voice file hand-rolls renameSync or a .tmp write", () => {
    const offenders = files.filter((name) => {
      const source = fs.readFileSync(path.join(dir, name), "utf8");
      return /renameSync\s*\(/.test(source) || /\.tmp[`"']/.test(source);
    });
    expect(offenders).toEqual([]);
  });
});
