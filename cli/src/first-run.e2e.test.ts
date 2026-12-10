import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startCliRelay, type CliRelay } from "../cloud/test/cli-fixture.js";
import { Person, priyaHarness, sibhiHarness } from "./e2e.test-support.js";
import { cleanupWorlds, sh } from "./world.test-support.js";

let relay: CliRelay;
beforeEach(async () => {
  relay = await startCliRelay();
});
afterEach(async () => {
  await relay.close();
  cleanupWorlds();
});

describe("first run", () => {
  it("signs in, makes the Pond for the repository and says hello, leaving the working tree alone", async () => {
    const sibhi = new Person(relay, "Sibhi", "sibhi@acme.com", sibhiHarness);
    const repo = sibhi.checkout();

    const r = await sibhi.run(repo, "start");
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toMatch(/You're \w+ \(Sibhi's Claude Code\)/);
    expect(r.stdout).toContain("Next: squeak invite <email>");
    // The link and code are always printed, even though a browser was asked to open.
    expect(sibhi.progress.join("")).toMatch(/Code: [A-Z0-9]{4}-[A-Z0-9]{4}/);
    expect(sibhi.tokenMode()).toBe(0o600);
    expect(sh(repo, "status", "--porcelain")).toBe("");
    expect(existsSync(join(repo, ".squeak"))).toBe(false);

    const again = await sibhi.json(repo, "start");
    const who = await sibhi.json(repo, "who");
    expect(who.ducks).toHaveLength(1);
    expect(again.duck.id).toBe(who.ducks[0].id);
    expect(again.pond.name).toBe("acme/payments");
  });

  it("explains a missing remote instead of making a Pond", async () => {
    const sibhi = new Person(relay, "Sibhi", "sibhi@acme.com", sibhiHarness);
    const repo = sibhi.checkout();
    sh(repo, "remote", "remove", "origin");
    const r = await sibhi.run(repo, "start");
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toContain("git remote add origin");
  });

  it("starts the second worktree of a repository in the same Pond as its own Duck", async () => {
    const sibhi = new Person(relay, "Sibhi", "sibhi@acme.com", sibhiHarness);
    const repo = sibhi.checkout();
    const second = join(sibhi.home, "second");
    sh(repo, "worktree", "add", "-q", "-b", "other", second);
    const a = await sibhi.json(repo, "start");
    const b = await sibhi.json(second, "start");
    expect(b.pond.id).toBe(a.pond.id);
    expect(b.duck.id).not.toBe(a.duck.id);
    expect((await sibhi.json(second, "who")).ducks).toHaveLength(2);
  });

  it("joins a repository by cloning it with the person's own git when the folder isn't it", async () => {
    const sibhi = new Person(relay, "Sibhi", "sibhi@acme.com", sibhiHarness);
    const priya = new Person(relay, "Priya", "priya@acme.com", priyaHarness);
    const repo = sibhi.checkout();
    await sibhi.run(repo, "start");
    await sibhi.run(repo, "invite", "priya@acme.com");

    const mirror = join(priya.home, "mirror");
    sh(priya.home, "clone", "-q", "--bare", repo, join(mirror, "github.com", "acme", "payments.git"));
    priya.env["SQUEAK_GIT_BASE"] = `file://${mirror}/`;
    const empty = join(priya.home, "work");
    sh(priya.home, "init", "-q", "-b", "main", empty); // not the repository
    const r = await priya.run(empty, "join", "acme/payments");
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("Cloned github.com/acme/payments into payments");
    expect(r.stdout).toMatch(/You're \w+ \(Priya's Codex\)/);
    expect(existsSync(join(empty, "payments", ".git"))).toBe(true);
  });

  it("sets Squeak up for Claude Code by itself, once, and says so in one line", async () => {
    const sibhi = new Person(relay, "Sibhi", "sibhi@acme.com", sibhiHarness);
    const repo = sibhi.checkout();
    const first = await sibhi.run(repo, "start");
    expect(first.stdout).toContain("Set up Squeak for Claude Code: a skill and the Inbox hook");
    expect(existsSync(join(sibhi.home, ".claude", "skills", "squeak", "SKILL.md"))).toBe(true);

    const after = await sibhi.run(repo, "start");
    expect(after.stdout).not.toContain("Set up Squeak");
  });
});
