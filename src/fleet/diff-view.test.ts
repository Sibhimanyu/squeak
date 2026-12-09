import { describe, expect, it } from "vitest";

import { DiffReader, parseNumstat, renderDiffSummary, stripDiffPreamble, type DiffFile } from "./diff-view.js";

function file(overrides: Partial<DiffFile> = {}): DiffFile {
  return { path: "src/a.ts", insertions: 10, deletions: 2, binary: false, untracked: false, ...overrides };
}

describe("parseNumstat", () => {
  it("reads insertions, deletions and path", () => {
    expect(parseNumstat("120\t8\tsrc/a.ts\n3\t0\tREADME.md\n")).toEqual([
      { path: "src/a.ts", insertions: 120, deletions: 8, binary: false, untracked: false },
      { path: "README.md", insertions: 3, deletions: 0, binary: false, untracked: false },
    ]);
  });

  it("marks binary files instead of reporting zero changes", () => {
    const [entry] = parseNumstat("-\t-\tassets/logo.png\n");
    expect(entry?.binary).toBe(true);
    expect(entry?.path).toBe("assets/logo.png");
  });
});

describe("stripDiffPreamble", () => {
  it("drops the header that just repeats the filename", () => {
    const patch = [
      "diff --git a/src/a.ts b/src/a.ts",
      "index 1234567..89abcde 100644",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,3 +1,4 @@",
      " context",
      "+added",
    ].join("\n");

    expect(stripDiffPreamble(patch)).toBe("@@ -1,3 +1,4 @@\n context\n+added");
  });
});

describe("renderDiffSummary", () => {
  it("leads with the totals and names the base", () => {
    const text = renderDiffSummary(
      {
        baseRef: "origin/main",
        files: [file({ insertions: 120, deletions: 8 }), file({ path: "README.md", insertions: 3, deletions: 0 })],
        insertions: 123,
        deletions: 8,
        truncated: false,
      },
      "squeak · ushuaia",
    );

    expect(text).toContain("squeak · ushuaia");
    expect(text).toContain("diff vs `origin/main`");
    expect(text).toContain("+123/−8 across 2 files");
    expect(text).toContain("src/a.ts");
  });

  it("marks new files, which is how an agent's output usually arrives", () => {
    const text = renderDiffSummary(
      { baseRef: null, files: [file({ untracked: true })], insertions: 10, deletions: 2, truncated: false },
      "x",
    );

    expect(text).toContain("(new)");
    expect(text).toContain("uncommitted changes");
  });
});

describe("DiffReader", () => {
  function fakeGit(responses: Record<string, string | Error>, seen?: string[][]) {
    return async (_dir: string, args: string[]): Promise<string> => {
      seen?.push(args);
      const key = args.join(" ");
      const match = Object.entries(responses).find(([prefix]) => key.startsWith(prefix));
      if (!match) {
        throw new Error(`no stub for git ${key}`);
      }
      if (match[1] instanceof Error) {
        throw match[1];
      }
      return match[1];
    };
  }

  it("diffs against the base branch, not HEAD", async () => {
    const seen: string[][] = [];
    const reader = new DiffReader({
      runGit: fakeGit(
        {
          "rev-parse --verify": "abc123\n",
          "diff --numstat origin/main": "120\t8\tsrc/a.ts\n",
          status: "",
        },
        seen,
      ),
    });

    const diff = await reader.readSummary("/repo", "origin/main");

    expect(diff?.baseRef).toBe("origin/main");
    expect(diff?.files[0]?.path).toBe("src/a.ts");
    expect(seen.some((args) => args.includes("origin/main"))).toBe(true);
  });

  it("includes untracked files, which is how agents create new ones", async () => {
    const reader = new DiffReader({
      runGit: fakeGit({
        "rev-parse --verify": "abc\n",
        "diff --numstat origin/main": "",
        status: "?? src/new.ts\n M src/old.ts\n",
        "diff --no-index --numstat": "42\t0\tsrc/new.ts\n",
      }),
    });

    const diff = await reader.readSummary("/repo", "origin/main");

    expect(diff?.files).toHaveLength(1);
    expect(diff?.files[0]).toMatchObject({ path: "src/new.ts", insertions: 42, untracked: true });
  });

  it("returns null when the directory is not a repository", async () => {
    const reader = new DiffReader({ runGit: fakeGit({}) });
    expect(await reader.readSummary("/gone", null)).toBeNull();
  });
});

describe("DiffReader.readChanges (real git)", () => {
  it("lists A/M/D/R and untracked files with counts, and diffs only listed paths", async () => {
    const { execFileSync } = await import("node:child_process");
    const fs = await import("node:fs");
    const os = await import("node:os");
    const nodePath = await import("node:path");
    const dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), "squeak-changes-"));
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", dir, "-c", "user.email=a@b.c", "-c", "user.name=t", ...args], { stdio: "pipe" });
    git("init", "-q", "-b", "main");
    fs.writeFileSync(nodePath.join(dir, "keep.txt"), "one\ntwo\nthree\n");
    fs.writeFileSync(nodePath.join(dir, "gone.txt"), "bye\n");
    fs.writeFileSync(nodePath.join(dir, "old-name.txt"), "a\nb\nc\nd\ne\nf\ng\nh\n");
    git("add", ".");
    git("commit", "-q", "-m", "base");
    fs.writeFileSync(nodePath.join(dir, "keep.txt"), "one\nTWO\nthree\nfour\n");
    fs.rmSync(nodePath.join(dir, "gone.txt"));
    git("mv", "old-name.txt", "new-name.txt");
    fs.writeFileSync(nodePath.join(dir, "fresh.txt"), "x\ny\n");

    const reader = new DiffReader();
    const changes = await reader.readChanges(dir, "main");
    expect(changes).not.toBeNull();
    const byPath = Object.fromEntries(changes!.files.map((file) => [file.path, file]));
    expect(byPath["keep.txt"]).toMatchObject({ status: "M", added: 2, removed: 1 });
    expect(byPath["gone.txt"]).toMatchObject({ status: "D", added: 0, removed: 1 });
    expect(byPath["new-name.txt"]).toMatchObject({ status: "R", oldPath: "old-name.txt" });
    expect(byPath["fresh.txt"]).toMatchObject({ status: "A", added: 2, removed: 0 });
    expect(changes!.totals.files).toBe(4);

    const patch = await reader.readChangePatch(dir, "main", changes!, "keep.txt");
    expect(patch?.patch).toContain("+TWO");
    expect((await reader.readChangePatch(dir, "main", changes!, "fresh.txt"))?.patch).toContain("+x");
    expect(await reader.readChangePatch(dir, "main", changes!, "../../etc/passwd")).toBeNull();
    const small = await reader.readChangePatch(dir, "main", changes!, "keep.txt", 40);
    expect(small?.truncated).toBe(true);
    expect(await reader.readChanges(os.tmpdir() + "/definitely-not-a-repo-xyz", null)).toBeNull();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("DiffReader.readChanges with many untracked files", () => {
  it("counts the untracked files side by side, not one process after another, and keeps their order", async () => {
    const names = Array.from({ length: 24 }, (_, i) => `new${String(i).padStart(2, "0")}.ts`);
    let running = 0;
    let peak = 0;
    const runGit = async (_dir: string, args: string[]): Promise<string> => {
      if (args[0] === "status") return names.map((n) => `?? ${n}\n`).join("");
      if (args[0] === "diff" && args.includes("--no-index")) {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running -= 1;
        const name = args[args.length - 1]!;
        return `${Number(name.slice(3, 5)) + 1}\t0\t${name}\n`;
      }
      return "";
    };
    const set = await new DiffReader({ runGit }).readChanges("/repo", null);
    expect(peak).toBeGreaterThan(1);
    expect(set?.files.map((f) => f.path)).toEqual(names);
    expect(set?.files.map((f) => f.added)).toEqual(names.map((_, i) => i + 1));
  });
});
