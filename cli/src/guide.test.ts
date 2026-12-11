import { afterEach, describe, expect, it } from "vitest";
import { run } from "./run.js";
import { cleanupWorlds, makeRepo, makeWorld, signIn } from "./world.test-support.js";
import { writeState } from "./state.js";
import { findRepo } from "./git.js";

afterEach(cleanupWorlds);

describe("the Guide", () => {
  it("is what an agent gets from a bare `squeak`: short, and ends with the next command", async () => {
    const w = makeWorld();
    const r = await run([], w.ctx(w.home));
    expect(r.exitCode).toBe(0);
    const lines = r.stdout.trimEnd().split("\n");
    expect(lines.length).toBeLessThan(40);
    expect(lines.at(-1)).toBe("Next: squeak start");
    expect(r.stdout).toContain("squeak inbox --wait");
  });

  it("is the same words in --json, with the next command beside it", async () => {
    const w = makeWorld();
    const r = await run(["--json"], w.ctx(w.home));
    const body = JSON.parse(r.stdout) as { guide: string; next: string };
    expect(body.guide).toContain("Pond");
    expect(body.next).toBe("squeak start");
  });

  it("comes with the error when a command runs before sign-in", async () => {
    const w = makeWorld();
    const repo = makeRepo();
    const r = await run(["board"], w.ctx(repo));
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toContain("not signed in");
    expect(r.stdout).toContain("Fix: Run `squeak start`");
    expect(r.stdout).toContain("The loop:");
  });

  it("comes with the error when a command runs before hello", async () => {
    const w = makeWorld();
    signIn(w);
    const repo = makeRepo();
    const found = await findRepo(w.ctx(repo) as never);
    await writeState(found!.gitDir, {
      pond: { id: "p1", name: "acme/payments", remote: "github.com/acme/payments" },
      ducks: [],
      seen: {},
    });
    const r = await run(["say", "hi"], w.ctx(repo));
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toContain("hello");
    expect(r.stdout).toContain("The loop:");
  });

  it("keeps the top-level Guide short and points at the playbooks", async () => {
    const w = makeWorld();
    const r = await run([], w.ctx(w.home));
    expect(r.stdout.trimEnd().split("\n").length).toBeLessThanOrEqual(25);
    expect(r.stdout).toContain("squeak guide");
  });

  it("prints one playbook for a topic", async () => {
    const w = makeWorld();
    const r = await run(["guide", "waiting"], w.ctx(w.home));
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("squeak inbox --wait 60");
    expect(r.stdout).toContain("8 wakes in a row");
  });

  it("lists the topics when none is named, and when the name is unknown", async () => {
    const w = makeWorld();
    for (const argv of [["guide"], ["guide", "nonsense"]]) {
      const r = await run(argv, w.ctx(w.home));
      for (const t of ["start", "split", "task", "overlap", "person", "waiting", "end"]) expect(r.stdout).toContain(t);
    }
    expect((await run(["guide", "nonsense"], w.ctx(w.home))).exitCode).toBe(1);
  });

  it("answers an unknown command with a sentence and the way out", async () => {
    const w = makeWorld();
    const r = await run(["frobnicate"], w.ctx(w.home));
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toContain("Run `squeak` for the Guide");
  });
});
