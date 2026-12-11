import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { run } from "./run.js";
import { cleanupWorlds, makeRepo, makeWorld } from "./world.test-support.js";

afterEach(cleanupWorlds);

describe("setup for Claude Code", () => {
  it("writes a skill and the hook beside what is already in settings, and undo removes exactly those", async () => {
    const w = makeWorld();
    const claude = join(w.home, ".claude");
    mkdirSync(claude, { recursive: true });
    const theirs = {
      model: "opus",
      hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: "echo mine" }] }] },
    };
    writeFileSync(join(claude, "settings.json"), JSON.stringify(theirs));

    const on = await run(["setup", "claude-code", "--hook"], w.ctx(w.home));
    expect(on.exitCode).toBe(0);
    expect(existsSync(join(claude, "skills", "squeak", "SKILL.md"))).toBe(true);
    const during = JSON.parse(readFileSync(join(claude, "settings.json"), "utf8")) as typeof theirs;
    expect(during.model).toBe("opus");
    expect(JSON.stringify(during)).toContain("squeak inbox --hook");
    expect(JSON.stringify(during)).toContain("echo mine");

    const off = await run(["setup", "claude-code", "--undo"], w.ctx(w.home));
    expect(off.exitCode).toBe(0);
    expect(existsSync(join(claude, "skills", "squeak"))).toBe(false);
    expect(JSON.parse(readFileSync(join(claude, "settings.json"), "utf8"))).toEqual(theirs);
  });

  it("installs the Inbox hook by default, says so plainly, and leaves settings alone with --no-hook", async () => {
    const w = makeWorld();
    await run(["setup", "claude-code", "--no-hook"], w.ctx(w.home));
    expect(existsSync(join(w.home, ".claude", "settings.json"))).toBe(false);
    const r = await run(["setup", "claude-code"], w.ctx(w.home));
    expect(r.stdout).toContain("Added the Squeak Inbox hook to Claude Code");
    expect(r.stdout).toContain("squeak setup --undo");
    expect(readFileSync(join(w.home, ".claude", "settings.json"), "utf8")).toContain("squeak inbox --hook");
  });
});

describe("setup for Codex", () => {
  it("adds a marked block to AGENTS.md, keeps the rest, and undo takes only the block", async () => {
    const w = makeWorld();
    const codex = join(w.home, ".codex");
    mkdirSync(codex, { recursive: true });
    writeFileSync(join(codex, "AGENTS.md"), "# My rules\n\nBe brief.\n");

    await run(["setup", "codex"], w.ctx(w.home));
    const during = readFileSync(join(codex, "AGENTS.md"), "utf8");
    expect(during).toContain("Be brief.");
    expect(during).toContain("squeak");

    await run(["setup", "codex", "--undo"], w.ctx(w.home));
    expect(readFileSync(join(codex, "AGENTS.md"), "utf8")).toBe("# My rules\n\nBe brief.\n");
  });

  it("removes a file it made itself", async () => {
    const w = makeWorld();
    await run(["setup", "codex"], w.ctx(w.home));
    await run(["setup", "codex", "--undo"], w.ctx(w.home));
    expect(existsSync(join(w.home, ".codex", "AGENTS.md"))).toBe(false);
  });
});

describe("setup for each harness", () => {
  const cases: { harness: string; file: (home: string, repo: string) => string }[] = [
    { harness: "claude-code", file: (h) => join(h, ".claude", "skills", "squeak", "SKILL.md") },
    { harness: "codex", file: (h) => join(h, ".codex", "AGENTS.md") },
    { harness: "gemini-cli", file: (h) => join(h, ".gemini", "GEMINI.md") },
    { harness: "cursor", file: (_h, r) => join(r, ".cursor", "rules", "squeak.mdc") },
    { harness: "agents", file: (_h, r) => join(r, "AGENTS.md") },
  ];
  for (const { harness, file } of cases) {
    it(`${harness}: writes the playbooks where that agent reads them, and undo removes exactly that`, async () => {
      const w = makeWorld();
      const repo = makeRepo();
      const before = readdirSync(repo).sort();
      await run(["setup", harness], w.ctx(repo));
      const text = readFileSync(file(w.home, repo), "utf8");
      expect(text).toContain("squeak guide overlap");
      expect(text).toContain("squeak inbox --wait");

      await run(["setup", harness, "--undo"], w.ctx(repo));
      expect(existsSync(file(w.home, repo))).toBe(false);
      expect(readdirSync(repo).sort()).toEqual(before);
    });
  }
});
