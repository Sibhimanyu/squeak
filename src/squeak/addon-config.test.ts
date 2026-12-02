import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { addonConfigFor } from "./addon-config.js";

const config = {
  dbPath: "/s/state.db",
  supportDir: "/s",
  workspacesRoot: "/w",
  defaultFallbackModel: "sonnet",
  defaultPermissionMode: "default",
  claudeBin: "/bin/claude",
  codexBin: "/bin/codex",
  handsAppPath: null,
  activeWindowMs: 5,
  hookPort: 8477,
  idleAfterMs: 7,
};

describe("addonConfigFor", () => {
  it("hands an add-on exactly these fields, with the native host's database in the support folder", () => {
    expect(addonConfigFor(config)).toEqual({ ...config, nativeDbPath: path.join("/s", "native.db") });
  });

  it("is the only definition: the daemon and the CLI both import it", () => {
    for (const file of ["app.ts", "cli.ts"]) {
      const source = fs.readFileSync(path.join(import.meta.dirname, file), "utf8");
      expect(source, file).not.toMatch(/function addonConfigFor/);
      expect(source, file).toContain("addon-config.js");
    }
    expect(fs.readFileSync(path.join(import.meta.dirname, "app.ts"), "utf8").match(/addonConfigFor\(/g)).toHaveLength(
      1,
    );
  });
});
