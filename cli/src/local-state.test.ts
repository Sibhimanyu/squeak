import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findRepo } from "./git.js";
import { run } from "./run.js";
import { readState, writeState } from "./state.js";
import { cleanupWorlds, makeRepo, makeWorld, sh, signIn } from "./world.test-support.js";

afterEach(cleanupWorlds);

describe("local state", () => {
  it("is per worktree, and adds nothing to the working tree", async () => {
    const w = makeWorld();
    const main = makeRepo();
    const other = join(w.home, "second");
    sh(main, "worktree", "add", "-q", "-b", "feature", other);
    const a = await findRepo(w.ctx(main) as never);
    const b = await findRepo(w.ctx(other) as never);
    expect(a!.gitDir).not.toBe(b!.gitDir);

    await writeState(a!.gitDir, { pond: { id: "p1", name: "n", remote: "r" }, ducks: [], seen: {} });
    expect((await readState(b!.gitDir)).pond).toBeUndefined();
    expect(sh(main, "status", "--porcelain")).toBe("");
  });
});

describe("two Ducks in one folder", () => {
  async function twoDucks() {
    const w = makeWorld();
    signIn(w);
    const repo = makeRepo();
    const found = await findRepo(w.ctx(repo) as never);
    await writeState(found!.gitDir, {
      pond: { id: "p1", name: "acme/payments", remote: "github.com/acme/payments" },
      ducks: [
        { id: "d1", name: "Ember", harness: "claude-code", owner: "Sibhi" },
        { id: "d2", name: "Pip", harness: "codex", owner: "Sibhi" },
      ],
      seen: {},
    });
    return { w, repo };
  }

  it("asks which one you are before doing anything", async () => {
    const { w, repo } = await twoDucks();
    const r = await run(["say", "hello team"], w.ctx(repo));
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toContain("Ember, Pip");
    expect(r.stdout).toContain("--as <name>");
  });

  it("accepts --as and SQUEAK_DUCK, and refuses a name that isn't here", async () => {
    const { w, repo } = await twoDucks();
    // The relay is out of reach on purpose: getting as far as the network means the Duck was accepted.
    const offline = await run(["say", "hi", "--as", "pip"], w.ctx(repo));
    expect(offline.stdout).toContain("couldn't be reached");
    w.env["SQUEAK_DUCK"] = "Ember";
    const viaEnv = await run(["say", "hi"], w.ctx(repo));
    expect(viaEnv.stdout).toContain("couldn't be reached");
    const wrong = await run(["say", "hi", "--as", "Zed"], w.ctx(repo));
    expect(wrong.stdout).toContain("No Duck called Zed");
  });
});

describe("the Inbox hook", () => {
  it("stays silent and succeeds when signed out, outside a repository, or when Squeak is down", async () => {
    const w = makeWorld();
    const signedOut = await run(["inbox", "--hook"], w.ctx(w.home));
    expect(signedOut).toEqual({ stdout: "", exitCode: 0 });

    signIn(w);
    const repo = makeRepo();
    const found = await findRepo(w.ctx(repo) as never);
    await writeState(found!.gitDir, {
      pond: { id: "p1", name: "acme/payments", remote: "github.com/acme/payments" },
      ducks: [{ id: "d1", name: "Ember", harness: "claude-code", owner: "Sibhi" }],
      seen: {},
    });
    const down = await run(["inbox", "--hook"], w.ctx(repo));
    expect(down).toEqual({ stdout: "", exitCode: 0 });
  });
});
