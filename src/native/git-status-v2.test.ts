import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { parseStatusV2 } from "./git-actions.js";

const run = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

describe("parseStatusV2", () => {
  it("reads the branch, its upstream and counts changes, leaving .context/ out", () => {
    const out = [
      "# branch.oid abc",
      "# branch.head feature/x",
      "# branch.upstream origin/feature/x",
      "# branch.ab +1 -0",
      "1 .M N... 100644 100644 100644 a b src/a file.ts",
      "2 R. N... 100644 100644 100644 a b R100 new.ts\told.ts",
      "u UU N... 1 2 3 4 a b c conflict.ts",
      "? .context/notes.md",
      "? fresh.ts",
      "! ignored.log",
    ].join("\n");
    expect(parseStatusV2(out)).toEqual({ branch: "feature/x", upstream: "origin/feature/x", dirty: 4 });
  });

  it("names a detached head HEAD and an unborn branch null", () => {
    expect(parseStatusV2("# branch.oid abc\n# branch.head (detached)\n").branch).toBe("HEAD");
    expect(parseStatusV2("# branch.oid (initial)\n# branch.head main\n").branch).toBeNull();
  });

  it("agrees with the old porcelain count on a real repository", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "status-v2-"));
    try {
      run(dir, "init", "-q", "-b", "main");
      fs.writeFileSync(path.join(dir, "a file.ts"), "x\n");
      fs.writeFileSync(path.join(dir, "b.ts"), "x\n");
      run(dir, "add", "-A");
      run(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init");
      fs.appendFileSync(path.join(dir, "a file.ts"), "y\n");
      fs.mkdirSync(path.join(dir, ".context"));
      fs.writeFileSync(path.join(dir, ".context", "n.md"), "n\n");
      fs.writeFileSync(path.join(dir, "new one.ts"), "n\n");
      run(dir, "mv", "b.ts", "c.ts");
      const v2 = parseStatusV2(run(dir, "status", "--porcelain=v2", "--branch", "--untracked-files=all"));
      const old = run(dir, "status", "--porcelain", "--untracked-files=all")
        .split("\n")
        .filter((l) => l && !l.slice(3).startsWith(".context/")).length;
      expect(v2.branch).toBe("main");
      expect(v2.upstream).toBeNull();
      expect(v2.dirty).toBe(old);
      expect(v2.dirty).toBe(3);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
