import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { INVITE_STATES, POND_ID, RELAY_KINDS, TASK_STATES, kindsWith, normEmail } from "./pond-wire.js";

const RELAY = path.join(__dirname, "../../cloud/catalyst-relay/functions/squeak_relay");
// scripts/ is outside tsconfig rootDir, so the generator is loaded by path at run time.
const GEN = path.join(__dirname, "../../scripts/gen-relay-wire.ts");
const { idsJsText, kindsJsonText, kindTagsJsonText } = (await import(GEN)) as {
  idsJsText: () => string;
  kindsJsonText: () => string;
  kindTagsJsonText: () => string;
};
const read = (name: string) => fs.readFileSync(path.join(RELAY, name), "utf8");

describe("pond-wire", () => {
  it("kinds.json is the generated list, byte for byte", () => {
    expect(JSON.parse(read("kinds.json"))).toEqual(RELAY_KINDS.map((k) => k.kind));
    expect(kindsJsonText()).toBe(read("kinds.json"));
  });
  it("kind-tags.json is the generated text", () => {
    expect(kindTagsJsonText()).toBe(read("kind-tags.json"));
  });
  it("ids.js is the generated text", () => {
    expect(idsJsText()).toBe(read("ids.js"));
  });
  it("the Pond id is 22 to 64 URL-safe characters", () => {
    expect(POND_ID.test("a".repeat(21))).toBe(false);
    expect(POND_ID.test("a".repeat(22))).toBe(true);
    expect(POND_ID.test("a".repeat(64))).toBe(true);
    expect(POND_ID.test("a".repeat(65))).toBe(false);
    expect(POND_ID.test("a".repeat(21) + "!")).toBe(false);
  });
  it("states: dropped is a Task state, declined the one declined spelling", () => {
    expect(TASK_STATES).toContain("dropped");
    expect(INVITE_STATES).toContain("declined");
    expect(INVITE_STATES as readonly string[]).not.toContain("denied");
  });
  it("tags match the sets the relay declares today", () => {
    expect(kindsWith("feed")).toEqual(kindsWith("pond"));
    expect(kindsWith("feed")).toHaveLength(12);
    expect(new Set(kindsWith("write-scope"))).toEqual(new Set(["tcmds", "joins", "holds", "rposts"]));
    expect(kindsWith("relay-owned")).toEqual(["devreqs", "devresults"]);
    expect(RELAY_KINDS).toHaveLength(28);
  });
  it("normEmail is null-safe", () => {
    expect(normEmail("  Pat@Example.COM ")).toBe("pat@example.com");
    expect(normEmail(null)).toBe("");
    expect(normEmail(undefined)).toBe("");
  });
});
