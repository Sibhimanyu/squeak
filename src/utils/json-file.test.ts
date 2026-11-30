import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { readJson, writeJsonAtomic } from "./json-file.js";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "json-file-"));
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("writeJsonAtomic", () => {
  it("writes with the mode and leaves no temp file", () => {
    const f = path.join(dir, "a.json");
    writeJsonAtomic(f, { a: 1 }, { mode: 0o600 });
    expect(fs.statSync(f).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(f, "utf8")).toBe('{"a":1}');
    expect(fs.readdirSync(dir).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });

  it("honours indentation and a trailing newline", () => {
    const f = path.join(dir, "a.json");
    writeJsonAtomic(f, { a: 1 }, { mode: 0o600, space: 2, newline: true });
    expect(fs.readFileSync(f, "utf8")).toBe('{\n  "a": 1\n}\n');
  });

  it("keeps the old file and removes the temp when the rename throws", () => {
    const f = path.join(dir, "a.json");
    fs.writeFileSync(f, '{"old":true}');
    vi.spyOn(fs, "renameSync").mockImplementation(() => {
      throw new Error("boom");
    });
    expect(() => writeJsonAtomic(f, { a: 1 }, { mode: 0o600 })).toThrow("boom");
    expect(fs.readFileSync(f, "utf8")).toBe('{"old":true}');
    expect(fs.readdirSync(dir)).toEqual(["a.json"]);
  });
});

describe("readJson", () => {
  const schema = z.object({ a: z.number() });
  it("returns the parsed value", () => {
    const f = path.join(dir, "a.json");
    fs.writeFileSync(f, '{"a":1}');
    expect(readJson(f, schema)).toEqual({ a: 1 });
  });
  it("is null for a missing file, a schema mismatch and bad JSON", () => {
    const f = path.join(dir, "a.json");
    expect(readJson(f, schema)).toBeNull();
    fs.writeFileSync(f, '{"a":"x"}');
    expect(readJson(f, schema)).toBeNull();
    fs.writeFileSync(f, "{nope");
    expect(readJson(f, schema)).toBeNull();
  });
});
