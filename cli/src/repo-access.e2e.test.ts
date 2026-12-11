import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startCliRelay, type CliRelay } from "../cloud/test/cli-fixture.js";
import { Person, priyaHarness, sibhiHarness } from "./e2e.test-support.js";
import { cleanupWorlds, makeRepo, sh, tmp } from "./world.test-support.js";

let relay: CliRelay;
beforeEach(async () => {
  relay = await startCliRelay();
});
afterEach(async () => {
  await relay.close();
  cleanupWorlds();
});

/**
 * A stand-in for GitHub's `gh`: answers the few calls Squeak makes and logs every call. With `invitation`, the person has a
 * pending repository invitation, and accepting it (the PATCH) is what makes the repository appear in the mirror.
 */
function fakeGh(opts: {
  login?: string;
  visibility?: string;
  invitation?: { id: string; source: string; into: string; flag: string };
  /** A file the PUT (giving access) creates: the invitation above appears once it exists. */
  grants?: string;
}): {
  path: string;
  calls: () => string;
} {
  const dir = tmp("gh");
  const log = join(dir, "calls.log");
  const path = join(dir, "gh");
  const inv = opts.invitation;
  writeFileSync(
    path,
    `#!/bin/sh
echo "$@" >> "${log}"
case "$1 $2" in
  "api user") ${opts.login ? `echo ${opts.login}` : "exit 1"} ;;
  "api user/repository_invitations") ${inv ? `[ -e "${inv.flag}" ] && echo ${inv.id}` : "exit 0"} ;;
  "repo view") case "$*" in *visibility*) echo '{"visibility":"${opts.visibility ?? "PUBLIC"}"}' ;; *) exit 1 ;; esac ;;
  "api -X") case "$3" in
    PUT) ${opts.grants ? `touch "${opts.grants}"` : "true"} ;;
    PATCH) ${inv ? `git clone -q --bare "${inv.source}" "${inv.into}"` : "true"} ;;
  esac; exit 0 ;;
  *) exit 1 ;;
esac
`,
  );
  chmodSync(path, 0o755);
  writeFileSync(log, "");
  return { path, calls: () => readFileSync(log, "utf8") };
}

/** Sibhi owns the Pond and has invited Priya; Priya has an empty folder and a mirror that does not have the repository. */
async function invited(ghFor: (mirror: string) => string) {
  const sibhi = new Person(relay, "Sibhi", "sibhi@acme.com", sibhiHarness);
  const priya = new Person(relay, "Priya", "priya@acme.com", priyaHarness);
  const s = sibhi.checkout();
  await sibhi.run(s, "start");
  await sibhi.run(s, "invite", "priya@acme.com");
  const mirror = tmp("mirror");
  priya.env["SQUEAK_GH"] = ghFor(mirror);
  mkdirSync(join(mirror, "github.com", "acme"), { recursive: true });
  priya.env["SQUEAK_GIT_BASE"] = `file://${mirror}/`;
  const empty = join(priya.home, "work");
  sh(priya.home, "init", "-q", "-b", "main", empty);
  return { sibhi, priya, s, empty, mirror };
}

describe("joining a repository the person can't open", () => {
  it("tells a person with no GitHub sign-in exactly how to sign in", async () => {
    const { priya, empty } = await invited(() => "/nonexistent/gh");
    const r = await priya.run(empty, "join", "acme/payments");
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toContain("isn't signed in to GitHub");
    expect(r.stdout).toContain("squeak github setup");
    expect(r.stdout).toContain("type `! gh auth login` in this chat");
    expect(r.stdout).toContain("https://github.com/signup");
    const j = JSON.parse((await priya.run(empty, "join", "acme/payments", "--json")).stdout);
    expect(j.error).toBe("github_signin_needed");
  });

  it("makes the person a Member at once, asks the inviter with the linked GitHub login, and waits with exit 0", async () => {
    const { sibhi, priya, s, empty } = await invited(() => fakeGh({ login: "priya-gh" }).path);
    const r = await priya.run(empty, "join", "acme/payments");
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("Priya joined Pond");
    expect(r.stdout).toContain("Asked Sibhi to give @priya-gh access to acme/payments.");
    expect(r.stdout).toContain("start `squeak wait` as a background command");
    expect(JSON.parse((await priya.run(empty, "join", "acme/payments", "--json")).stdout).state).toBe(
      "waiting_for_repo_access",
    );

    const members = (await sibhi.json(s, "who")).members as { name: string; github?: string; repoAccess?: string }[];
    expect(members.find((m) => m.name === "Priya")).toMatchObject({ github: "priya-gh", repoAccess: "none" });
    const inbox = await sibhi.json(s, "inbox");
    const notices = inbox.items.filter((i: { why: string }) => i.why === "access");
    expect(notices).toHaveLength(1);
    expect(notices[0].event.text).toContain("can't open acme/payments on GitHub yet. GitHub username: @priya-gh.");
    expect(notices[0].event.text).toContain("Your person already chose to invite them");
    expect(notices[0].event.text).not.toContain("Ask your person");
    // giving access failed here (no gh), so the Inbox names the command, and says there is nothing to ask
    expect(inbox.next).toContain("squeak access give @priya-gh; your invite already says yes");
  });

  it("gives an invited Member access on the inviter's next command of any kind, without asking anyone", async () => {
    const { sibhi, priya, s, empty } = await invited(() => fakeGh({ login: "priya-gh" }).path);
    await priya.run(empty, "join", "acme/payments");
    const sibhiGh = fakeGh({});
    sibhi.env["SQUEAK_GH"] = sibhiGh.path;
    const r = await sibhi.run(s, "board");
    expect(r.stdout).toContain("Gave Priya (@priya-gh) push access to acme/payments, as part of your invite.");
    expect(sibhiGh.calls()).toContain("api -X PUT repos/acme/payments/collaborators/priya-gh -f permission=push");
    const members = (await sibhi.json(s, "who")).members as { name: string; repoAccess?: string }[];
    expect(members.find((m) => m.name === "Priya")?.repoAccess).toBe("ok");
    expect(sibhiGh.calls().match(/PUT/g)).toHaveLength(1); // not again on the next command
    await sibhi.run(s, "board");
    expect(sibhiGh.calls().match(/PUT/g)).toHaveLength(1);
  });

  it("joins an empty repository: clones it, makes the Duck, and carries on", async () => {
    const { priya, empty, mirror } = await invited(() => fakeGh({ login: "priya-gh" }).path);
    const bare = join(mirror, "github.com", "acme", "payments.git");
    sh(mirror, "init", "-q", "--bare", "-b", "main", bare);
    const r = await priya.run(priya.home, "join", "acme/payments");
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("has no commits yet; Squeak clones it empty and carries on.");
    expect(r.stdout).toContain("Cloned github.com/acme/payments");
    expect(r.stdout).toMatch(/You're .* in Pond/);
    expect(r.stdout).not.toContain("isn't signed in to GitHub");
    expect(empty).toBeTruthy();
  });

  it("names the network when GitHub can't be reached, not a missing sign-in", async () => {
    const { priya, empty } = await invited(() => fakeGh({ login: "priya-gh" }).path);
    priya.env["SQUEAK_GIT_BASE"] = "https://unreachable.invalid/";
    const r = await priya.run(empty, "join", "acme/payments");
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toMatch(/couldn't reach GitHub|isn't reachable/);
    expect(r.stdout).not.toContain("isn't signed in");
  });

  it("wakes the invitee when access is given, and join accepts GitHub's invitation and clones", async () => {
    const source = makeRepo("https://github.com/acme/payments.git");
    let priyaGh!: ReturnType<typeof fakeGh>;
    const flag = join(tmp("grant"), "given");
    // The repository appears in the mirror only once GitHub's invitation is accepted.
    const { sibhi, priya, s, empty } = await invited((mirror) => {
      priyaGh = fakeGh({
        login: "priya-gh",
        invitation: { id: "4242", source, into: join(mirror, "github.com", "acme", "payments.git"), flag },
      });
      return priyaGh.path;
    });
    await priya.run(empty, "join", "acme/payments");
    const waiting = priya.run(empty, "wait");
    await new Promise((resolve) => setTimeout(resolve, 150));
    const sibhiGh = fakeGh({ grants: flag });
    sibhi.env["SQUEAK_GH"] = sibhiGh.path;
    const given = await sibhi.run(s, "access", "give", "@priya-gh");
    expect(given.stdout).toContain("Gave @priya-gh push access to acme/payments.");
    expect(sibhiGh.calls()).toContain("api -X PUT repos/acme/payments/collaborators/priya-gh -f permission=push");

    const woke = await waiting;
    expect(woke.stdout).toContain(
      "Squeak: Access given to acme/payments. Run `squeak join github.com/acme/payments` to clone.",
    );
    const joined = await priya.run(empty, "join", "github.com/acme/payments");
    expect(priyaGh.calls()).toContain("api -X PATCH user/repository_invitations/4242");
    expect(joined.stdout).toContain("Accepted GitHub's invitation to acme/payments.");
    expect(joined.stdout).toContain("Cloned github.com/acme/payments");
    const members = (await sibhi.json(s, "who")).members as { name: string; repoAccess?: string }[];
    expect(members.find((m) => m.name === "Priya")?.repoAccess).toBe("ok");
  });

  it("joins from inside an existing clone without cloning anything", async () => {
    const { priya } = await invited(() => fakeGh({ login: "priya-gh" }).path);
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

  it("says access comes with the invite, asks nobody, and still sends it", async () => {
    const { sibhi, s } = await owner(fakeGh({ visibility: "PRIVATE" }).path);
    const r = await sibhi.run(s, "invite", "priya@acme.com");
    expect(r.stdout).toContain("acme/payments is private.");
    expect(r.stdout).toContain("Your invite includes access");
    expect(r.stdout).toContain("Nothing to ask your person.");
    expect(r.stdout).toContain("Invite emailed to priya@acme.com");
  });

  it("gives push access in the same step when the invitee linked their GitHub login to their Squeak account", async () => {
    const priya = new Person(relay, "Priya", "priya@acme.com", priyaHarness);
    priya.env["SQUEAK_GH"] = fakeGh({ login: "priya-gh" }).path;
    await priya.run(priya.checkout(), "login");
    const gh = fakeGh({ visibility: "PRIVATE" });
    const { sibhi, s } = await owner(gh.path);
    const r = await sibhi.run(s, "invite", "priya@acme.com");
    expect(gh.calls()).toContain("api -X PUT repos/acme/payments/collaborators/priya-gh -f permission=push");
    expect(r.stdout).toContain("Gave @priya-gh access to acme/payments (the GitHub account linked to that email)");
    expect(r.stdout).not.toContain("Ask your person");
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
    expect(r.stdout).toContain("Your invite includes access");
    expect(r.stdout).toContain("Invite emailed to priya@acme.com");
  });
});

describe("GitHub on the Squeak account", () => {
  it("is linked from gh when the person signs in, and shows on their Member row", async () => {
    const priya = new Person(relay, "Priya", "priya@acme.com", priyaHarness);
    priya.env["SQUEAK_GH"] = fakeGh({ login: "priya-gh" }).path;
    const p = priya.checkout();
    await priya.run(p, "login");
    expect((await priya.run(p, "github")).stdout).toContain("GitHub @priya-gh is linked to your Squeak account.");
    await priya.run(p, "start");
    const me = (await priya.json(p, "who")).members as { name: string; github?: string }[];
    expect(me.find((m) => m.name === "Priya")?.github).toBe("priya-gh");
  });

  it("stays unlinked after `squeak github --unlink`, until a login is given by hand", async () => {
    const priya = new Person(relay, "Priya", "priya@acme.com", priyaHarness);
    priya.env["SQUEAK_GH"] = fakeGh({ login: "priya-gh" }).path;
    const p = priya.checkout();
    await priya.run(p, "login");
    expect((await priya.run(p, "github", "--unlink")).stdout).toContain("Unlinked GitHub");
    await priya.run(p, "start");
    expect((await priya.run(p, "github")).stdout).toContain("No GitHub account is linked");
    expect((await priya.run(p, "github", "@priya-other")).stdout).toContain("Linked GitHub @priya-other.");
  });
});
