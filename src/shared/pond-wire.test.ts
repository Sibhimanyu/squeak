import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { RELAY_KINDS, kindsWith } from "./pond-wire.js";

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
  it("tags match the sets the relay declares today", () => {
    expect(kindsWith("feed")).toEqual(kindsWith("pond"));
    expect(kindsWith("feed")).toHaveLength(13);
    expect(new Set(kindsWith("write-scope"))).toEqual(new Set(["tcmds", "joins", "holds", "rposts"]));
    expect(kindsWith("relay-owned")).toEqual(["devreqs", "devresults"]);
    expect(RELAY_KINDS).toHaveLength(28);
    // `memory` is written by the Owner only: not in a guest's write scope (10.1c).
    expect(kindsWith("write-scope")).not.toContain("memory");
    expect(kindsWith("feed")).toContain("memory");
  });
});
