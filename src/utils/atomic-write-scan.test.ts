// Scan test: native/, cloud/, squeak/, remote/ and addon-host write files through src/utils/json-file.ts.
// Only the named non-JSON moves below may call renameSync themselves.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const src = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

/** File (relative to src/) and the reason it may keep renameSync. */
const EXCLUDED: Record<string, string> = {
  "native/agent-sdk.ts": "moves a whole downloaded install folder into place",
  "native/store-schema.ts": "VACUUM INTO copy of native.db, renamed into place",
  "native/disk-cleanup.ts": "moves a whole folder to the trash destination",
  "native/folder-migration.ts": "moves whole Pond folders (main checkouts) into the pond-folders layout",
  "remote/web-account.ts": "the account avatar is binary photo bytes (moved out of remote-bridge.ts in 04.11b)",
  "native/room-task-folder.ts": "Task folder files are plain text written 0600 with O_EXCL, not JSON (19.16)",
};

function listSources(rel: string): string[] {
  const full = path.join(src, rel);
  if (fs.statSync(full).isFile()) return [rel];
  return fs.readdirSync(full, { recursive: true, encoding: "utf8" }).flatMap((name) => {
    const file = path.join(rel, name);
    return name.endsWith(".ts") && !name.endsWith(".test.ts") && fs.statSync(path.join(src, file)).isFile()
      ? [file]
      : [];
  });
}

const files = ["native", "cloud", "squeak", "remote", "addon-host.ts"].flatMap(listSources);

describe("native, cloud, squeak, remote and addon-host write atomically through json-file", () => {
  it("scans the sources", () => {
    expect(files.length).toBeGreaterThan(30);
  });

  it("only the named exclusions call renameSync", () => {
    const offenders = files.filter(
      (file) => !(file in EXCLUDED) && /renameSync\s*\(/.test(fs.readFileSync(path.join(src, file), "utf8")),
    );
    expect(offenders).toEqual([]);
  });

  it("the web account keeps exactly one renameSync (the avatar)", () => {
    const source = fs.readFileSync(path.join(src, "remote/web-account.ts"), "utf8");
    expect(source.match(/renameSync\s*\(/g)?.length).toBe(1);
  });
});
