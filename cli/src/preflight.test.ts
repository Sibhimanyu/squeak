import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startCliRelay, type CliRelay } from "../cloud/test/cli-fixture.js";
import { Person, sibhiHarness } from "./e2e.test-support.js";
import type { InstallDeps } from "./gh-install.js";
import { installGh } from "./gh-install.js";
import { run } from "./run.js";
import { cleanupWorlds, makeWorld, sh, tmp } from "./world.test-support.js";

let relay: CliRelay;
beforeEach(async () => {
  relay = await startCliRelay();
});
afterEach(async () => {
  await relay.close();
  cleanupWorlds();
});

/** A stand-in `gh`: signed in once `<dir>/signedin` exists; `repo create` adds the origin remote like the real one. */
function fakeGh(): { path: string; signIn: () => void; calls: () => string } {
  const dir = tmp("gh");
  const path = join(dir, "gh");
  writeFileSync(
    path,
    `#!/bin/sh
echo "$@" >> "${dir}/calls.log"
case "$1 $2" in
  "auth status") [ -e "${dir}/signedin" ] ;;
  "auth setup-git") exit 0 ;;
  "api user") echo evalperson ;;
  "repo create") git remote add origin "https://github.com/$3.git" ;;
  *) exit 1 ;;
esac
`,
  );
  chmodSync(path, 0o755);
  return {
    path,
    signIn: () => writeFileSync(join(dir, "signedin"), ""),
    calls: () => (existsSync(join(dir, "calls.log")) ? readFileSync(join(dir, "calls.log"), "utf8") : ""),
  };
}

const nextLines = (out: string) => out.split("\n").filter((l) => l.startsWith("Next:"));

describe("start preflight", () => {
  it("stops at the first gap with one Next step and exit 0: gh, GitHub sign-in, repository, remote", async () => {
    const gh = fakeGh();
    const w = makeWorld({ SQUEAK_GH: "/nonexistent/gh" });
    const nothing: InstallDeps = {
      hasBrew: async () => false,
      brewInstall: async () => false,
      download: async () => ({ ok: false, err: "offline" }),
    };
    const folder = tmp("folder");
    const go = async () => {
      const r = await run(["start"], w.ctx(folder, { ghInstall: nothing }));
      expect(r.exitCode).toBe(0);
      expect(nextLines(r.stdout)).toHaveLength(1);
      return r.stdout;
    };

    expect(await go()).toContain("Ask your person: install GitHub's CLI");

    w.env["SQUEAK_GH"] = gh.path;
    const signin = await go();
    expect(signin).toContain("Ask your person: type `! " + gh.path + " auth login`");
    expect(signin).toContain("Next: squeak start");

    gh.signIn();
    const notRepo = await go();
    expect(notRepo).toContain(`Ask your person: create a private GitHub repo evalperson/${folder.split("/").pop()}`);
    expect(notRepo).toContain("Next: squeak start --create");

    sh(folder, "init", "-q", "-b", "main");
    const noRemote = await go();
    expect(noRemote).toContain("no GitHub remote");
    expect(noRemote).toContain("Next: squeak start --create");
  });

  it("--create makes the repository, leaves secrets out, creates it private on GitHub, then starts the Pond", async () => {
    const gh = fakeGh();
    gh.signIn();
    const sibhi = new Person(relay, "Sibhi", "sibhi@acme.com", sibhiHarness);
    delete sibhi.env["SQUEAK_PREFLIGHT"];
    sibhi.env["SQUEAK_GH"] = gh.path;
    const folder = join(sibhi.home, "notes");
    mkdirSync(folder);
    writeFileSync(join(folder, "a.txt"), "hello\n");
    writeFileSync(join(folder, ".env"), "TOKEN=1\n");

    const r = await sibhi.run(folder, "start", "--create");
    expect(r.exitCode).toBe(0);
    expect(gh.calls()).toContain("repo create evalperson/notes --private --source");
    const said = sibhi.progress.join("");
    expect(said).toContain("Created the private GitHub repo evalperson/notes");
    expect(said).toContain("Left out .env");
    expect(sh(folder, "ls-files")).toBe("a.txt");
    expect(r.stdout).toMatch(/Pond evalperson\/notes/);
  });
});

describe("github setup", () => {
  const deps = (log: string[], brew: { has: boolean; ok: boolean }): InstallDeps => ({
    hasBrew: async () => brew.has,
    brewInstall: async () => (log.push("brew"), brew.ok),
    download: async () => (log.push("download"), { ok: true }),
  });
  const ctx = makeWorld().ctx("/tmp") as never;

  it("uses Homebrew when it is there, without downloading", async () => {
    const log: string[] = [];
    expect((await installGh(ctx, deps(log, { has: true, ok: true }))).how).toBe("brew");
    expect(log).toEqual(["brew"]);
  });

  it("downloads GitHub's archive when there is no Homebrew, or brew fails", async () => {
    const none: string[] = [];
    expect((await installGh(ctx, deps(none, { has: false, ok: false }))).how).toBe("download");
    expect(none).toEqual(["download"]);
    const failed: string[] = [];
    expect((await installGh(ctx, deps(failed, { has: true, ok: false }))).how).toBe("download");
    expect(failed).toEqual(["brew", "download"]);
  });
});

describe("sign-in from join", () => {
  it("sends the person back to the join, not to start, once login finishes", async () => {
    const sibhi = new Person(relay, "Sibhi", "sibhi@acme.com", sibhiHarness);
    const cwd = tmp("folder");
    const first = await run(["join", "acme/secret"], sibhi.ctx(cwd));
    expect(first.stdout).toContain("Next: squeak login --wait");
    const done = await run(["login", "--wait"], sibhi.ctx(cwd));
    expect(done.stdout).toContain("Next: squeak join acme/secret");
  });
});
