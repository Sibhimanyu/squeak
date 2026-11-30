// Guards 06.9c: the SQUEAK_CLEAN_START dev switch and the start-clean migration are gone. Must not test live boot behaviour.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FlotillaService } from "./service.js";

const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");

describe("SQUEAK_CLEAN_START is deleted", () => {
  it("FlotillaService has no startClean, whatever the env says", () => {
    process.env.SQUEAK_CLEAN_START = "on";
    try {
      expect("startClean" in FlotillaService.prototype).toBe(false);
    } finally {
      delete process.env.SQUEAK_CLEAN_START;
    }
  });

  it("the boot path no longer reads the switch", () => {
    for (const file of ["./index.ts", "./service.ts"]) {
      expect(read(file)).not.toMatch(/SQUEAK_CLEAN_START|cleanStartRequested|startClean|cleanStartedAt/);
    }
  });
});
