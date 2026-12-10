// Structural rules over src/: one small case each. They scan source text, so they stay cheap and need no fixtures.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(import.meta.dirname, "..");

function sources(rel: string): string[] {
  const full = path.join(SRC, rel);
  if (fs.statSync(full).isFile()) return [rel];
  return fs.readdirSync(full, { recursive: true, encoding: "utf8" }).flatMap((name) => {
    const file = path.join(rel, name);
    return /\.tsx?$/.test(name) && !name.endsWith(".test.ts") && fs.statSync(path.join(SRC, file)).isFile()
      ? [file]
      : [];
  });
}

const read = (file: string): string => fs.readFileSync(path.join(SRC, file), "utf8");

describe("structural rules", () => {
  it("src/ never imports addons/ (core builds with the folder deleted)", () => {
    const offenders = sources(".").filter((file) =>
      /(?:from|import)\s*\(?\s*["'][^"']*addons\/[^"']+["']/.test(read(file)),
    );
    expect(offenders).toEqual([]);
  });

  it("git is spawned only through utils/git.ts", () => {
    // checkpoints writes the file list to git's stdin; workspace-sources takes an injectable Runner.
    const excluded = new Set(["native/checkpoints.ts", "native/workspace-sources.ts"]);
    const direct = /\b(?:\w*(?:execFile|spawn)\w*|run)\s*\(\s*["']git["']/i;
    const offenders = ["fleet", "flotilla", "native"]
      .flatMap(sources)
      .filter((file) => !excluded.has(file) && !file.endsWith(".test-fixture.ts") && direct.test(read(file)));
    expect(offenders).toEqual([]);
  });

  it("renameSync is called only via utils/json-file, outside named non-JSON moves", () => {
    const excluded = new Set([
      "native/agent-sdk.ts", // a downloaded install folder
      "native/store-schema.ts", // VACUUM INTO copy of native.db
      "native/disk-cleanup.ts", // a folder to the trash
      "native/folder-migration.ts", // whole Pond folders
      "remote/web-account.ts", // binary avatar bytes
      "native/room-task-folder.ts", // plain-text Task files, O_EXCL
    ]);
    const offenders = ["native", "cloud", "squeak", "remote", "addon-host.ts"]
      .flatMap(sources)
      .filter((file) => !excluded.has(file) && /renameSync\s*\(/.test(read(file)));
    expect(offenders).toEqual([]);
  });
});
