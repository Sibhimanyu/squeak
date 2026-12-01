// Guards 06.9c/06.9d: the SQUEAK_CLEAN_START switch, the start-clean migration and the pond repair plan are gone.
import fs, { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { owner } from "./fixtures/owner-shape.js";
import { createFlotilla, type FlotillaDeps } from "./index.js";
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

describe("the pond repair plan is deleted (06.9d)", () => {
  it("FlotillaService has no repairPonds and the boot path never mentions the repair", () => {
    expect("repairPonds" in FlotillaService.prototype).toBe(false);
    for (const file of ["./index.ts", "./service.ts"]) {
      expect(read(file)).not.toMatch(/repairPonds|planRepair|applyRepair|repair\.js/);
    }
  });

  it("createFlotilla boots an owner-shape ponds.json with no repair pass: every record kept, no backup or journal", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flotilla-boot-"));
    const ponds: Record<string, unknown> = {};
    for (const r of owner.pondRecords)
      ponds[r.id] = { ...r, ownerKey: "k", location: null, keys: {}, current: 1, nonces: {} };
    fs.mkdirSync(path.join(dir, "flotilla"), { recursive: true });
    const file = path.join(dir, "flotilla", "ponds.json");
    fs.writeFileSync(file, JSON.stringify({ ponds }));
    const listProjects = vi.fn(() => []);
    const deps = {
      host: { on: vi.fn(), off: vi.fn() },
      starter: {},
      store: { listProjects },
      workspaces: {},
      sources: {},
      tools: {},
      supportDir: dir,
    } as unknown as FlotillaDeps;
    const flotilla = createFlotilla(deps, null);
    try {
      expect(flotilla.service).not.toBeNull();
      const after = JSON.parse(fs.readFileSync(file, "utf8")) as { ponds: Record<string, { name: string }> };
      expect(Object.keys(after.ponds).sort()).toEqual(owner.pondRecords.map((r) => r.id).sort());
      expect(after.ponds["SBEZ"]?.name).toBe("presentor");
      expect(fs.readdirSync(path.join(dir, "flotilla")).filter((f) => /\.bak-|repair-journal/.test(f))).toEqual([]);
      expect(listProjects).not.toHaveBeenCalled();
    } finally {
      flotilla.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
