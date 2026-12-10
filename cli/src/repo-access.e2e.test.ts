import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startCliRelay, type CliRelay } from "../cloud/test/cli-fixture.js";
import { Person, priyaHarness, sibhiHarness } from "./e2e.test-support.js";
import { cleanupWorlds, sh, tmp } from "./world.test-support.js";

let relay: CliRelay;
beforeEach(async () => {
  relay = await startCliRelay();
});
afterEach(async () => {
  await relay.close();
  cleanupWorlds();
});

/** A stand-in for GitHub's `gh`: answers the few calls Squeak makes and logs every call. */
function fakeGh(opts: { login?: string; visibility?: string }): { path: string; calls: () => string } {
  const dir = tmp("gh");
  const log = join(dir, "calls.log");
  const path = join(dir, "gh");
  writeFileSync(
    path,
    `#!/bin/sh
echo "$@" >> "${log}"
case "$1 $2" in
  "api user") ${opts.login ? `echo ${opts.login}` : "exit 1"} ;;
  "repo view") case "$*" in *visibility*) echo '{"visibility":"${opts.visibility ?? "PUBLIC"}"}' ;; *) exit 1 ;; esac ;;
  "api -X") exit 0 ;;
  *) exit 1 ;;
esac
`,
  );
  chmodSync(path, 0o755);
  writeFileSync(log, "");
  return { path, calls: () => readFileSync(log, "utf8") };
}

/** Sibhi owns the Pond and has invited Priya; Priya has an empty folder and a mirror that does not have the repository. */
async function invited(priyaGh: string) {
  const sibhi = new Person(relay, "Sibhi", "sibhi@acme.com", sibhiHarness);
  const priya = new Person(relay, "Priya", "priya@acme.com", priyaHarness);
  const s = sibhi.checkout();
  await sibhi.run(s, "start");
  await sibhi.run(s, "invite", "priya@acme.com");
  priya.env["SQUEAK_GH"] = priyaGh;
  const mirror = tmp("mirror");
  mkdirSync(join(mirror, "github.com", "acme"), { recursive: true });
  priya.env["SQUEAK_GIT_BASE"] = `file://${mirror}/`;
  const empty = join(priya.home, "work");
  sh(priya.home, "init", "-q", "-b", "main", empty);
  return { sibhi, priya, s, empty };
}

describe("joining a repository the person can't open", () => {
  it("tells a person with no GitHub sign-in exactly how to sign in", async () => {
    const { priya, empty } = await invited("/nonexistent/gh");
    const r = await priya.run(empty, "join", "acme/payments");
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toContain("isn't signed in to GitHub");
    expect(r.stdout).toContain("install GitHub's CLI");
    expect(r.stdout).toContain("type `! gh auth login` in this chat");
    expect(r.stdout).toContain("https://github.com/signup");
    const j = JSON.parse((await priya.run(empty, "join", "acme/payments", "--json")).stdout);
    expect(j.error).toBe("github_signin_needed");
  });

  it("asks the inviter for access once, waits with exit 0, and the inviter's agent is told what to do", async () => {
    const { sibhi, priya, s, empty } = await invited(fakeGh({ login: "priya-gh" }).path);
    const r = await priya.run(empty, "join", "acme/payments");
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("Asked Sibhi to give @priya-gh access to acme/payments.");
    expect(r.stdout).toContain("run `squeak join github.com/acme/payments` again");
    await priya.run(empty, "join", "acme/payments");

    const inbox = await sibhi.json(s, "inbox");
    const notices = inbox.items.filter((i: { why: string }) => i.why === "access");
    expect(notices).toHaveLength(1);
    expect(notices[0].event.text).toBe(
      "Priya (priya@acme.com) accepted your invite but can't see acme/payments on GitHub. Their GitHub username is @priya-gh. Ask your person before giving access: `gh api -X PUT repos/acme/payments/collaborators/priya-gh -f permission=push`.",
    );
    expect(inbox.next).toContain("squeak guide access");
  });

  it("joins from inside an existing clone without cloning anything", async () => {
    const { priya } = await invited(fakeGh({ login: "priya-gh" }).path);
    const r = await priya.run(priya.checkout(), "join", "acme/payments");
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("joined Pond");
    expect(r.stdout).not.toContain("Cloned");
  });
});

describe("inviting to a private repository", () => {
  async function owner(gh: string) {
    const sibhi = new Person(relay, "Sibhi", "sibhi@acme.com", sibhiHarness);
    sibhi.env["SQUEAK_GH"] = gh;
    const s = sibhi.checkout();
    await sibhi.run(s, "start");
    return { sibhi, s };
  }

  it("says the repository is private and what to ask, and still sends the invite", async () => {
    const { sibhi, s } = await owner(fakeGh({ visibility: "PRIVATE" }).path);
    const r = await sibhi.run(s, "invite", "priya@acme.com");
    expect(r.stdout).toContain(
      "acme/payments is private on GitHub. priya@acme.com needs access to join. Ask your person for their GitHub username, then run `squeak invite priya@acme.com --github <login>`.",
    );
    expect(r.stdout).toContain("Invite emailed to priya@acme.com");
  });

  it("gives the invitee repository access when told their GitHub username", async () => {
    const gh = fakeGh({ visibility: "PRIVATE" });
    const { sibhi, s } = await owner(gh.path);
    const r = await sibhi.run(s, "invite", "priya@acme.com", "--github", "priya-gh");
    expect(r.stdout).toContain("Gave @priya-gh access to acme/payments");
    expect(gh.calls()).toContain("api -X PUT repos/acme/payments/collaborators/priya-gh -f permission=push");
    expect(r.stdout).toContain("Invite emailed to priya@acme.com");
  });

  it("says plainly when it can't tell whether the repository is private", async () => {
    const { sibhi, s } = await owner("/nonexistent/gh");
    const r = await sibhi.run(s, "invite", "priya@acme.com");
    expect(r.stdout).toContain("priya@acme.com may need access to the repository to join.");
    expect(r.stdout).toContain("Invite emailed to priya@acme.com");
  });
});
