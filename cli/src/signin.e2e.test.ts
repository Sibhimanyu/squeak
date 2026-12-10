import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startCliRelay, type CliRelay } from "../cloud/test/cli-fixture.js";
import type { Ctx } from "./context.js";
import { run } from "./run.js";
import { cleanupWorlds, makeRepo, tmp } from "./world.test-support.js";

let relay: CliRelay;
beforeEach(async () => {
  relay = await startCliRelay();
});
afterEach(async () => {
  await relay.close();
  cleanupWorlds();
});

/** An agent's machine where the person is away until `approve` is called. */
function agent(relayUrl = relay.url) {
  const home = tmp("home");
  mkdirSync(join(home, ".config"), { recursive: true });
  const repo = makeRepo("https://github.com/Acme/Payments.git");
  let url = "";
  const ctx = (): Partial<Ctx> => ({
    env: {
      HOME: home,
      PATH: process.env["PATH"] ?? "",
      SQUEAK_RELAY_URL: relayUrl,
      SQUEAK_PREFLIGHT: "0",
      CLAUDECODE: "1",
    },
    cwd: repo,
    now: () => relay.now(),
    sleep: async (ms) => relay.advance(ms),
    openUrl: (u) => void (url = u.replace(/^https?:\/\/[^/]+/, relay.signInUrl)),
    progress: () => {},
    tty: false,
  });
  return {
    run: (...argv: string[]) => run(argv, ctx()),
    async approve() {
      relay.browserSession({ email: "sibhi@acme.com", name: "Sibhi" });
      await relay.approveInBrowser(url);
      relay.browserSession(null);
    },
  };
}

describe("agent-driven sign-in", () => {
  it("says the service is unreachable, with no status number, when sign-in can't be reached", async () => {
    const r = await agent("http://127.0.0.1:1").run("start", "--json");
    expect(r.exitCode).toBe(1);
    const body = JSON.parse(r.stdout) as { error: string; message: string; next: string };
    expect(body.error).toBe("service_unavailable");
    expect(body.message).toBe("Squeak's sign-in service isn't reachable right now.");
    expect(body.next).toContain("tell your person Squeak's service is down");
    expect(r.stdout).not.toMatch(/\b(401|404|50\d)\b/);
  });

  it("start without sign-in returns at once with the link and code, and never waits", async () => {
    const a = agent();
    const t0 = relay.now();
    const r = await a.run("start", "--json");
    expect(relay.now()).toBe(t0);
    expect(r.exitCode).toBe(0);
    const body = JSON.parse(r.stdout) as { state: string; url: string; code: string; next: string };
    expect(body.state).toBe("waiting_for_signin");
    expect(body.url).toContain("request=");
    expect(body.code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(body.next).toBe("squeak login --wait");
  });

  it("login without --wait also returns at once", async () => {
    const a = agent();
    await a.run("start");
    const t0 = relay.now();
    const r = await a.run("login", "--json");
    expect(r.exitCode).toBe(0);
    expect(relay.now()).toBe(t0);
  });

  it("login --wait keeps the same code, then completes once the person approves", async () => {
    const a = agent();
    const first = JSON.parse((await a.run("start", "--json")).stdout) as { code: string };
    const again = await a.run("login", "--wait", "--json");
    expect(again.exitCode).toBe(0);
    expect((JSON.parse(again.stdout) as { code: string }).code).toBe(first.code);

    await a.approve();
    const done = await a.run("login", "--wait");
    expect(done.exitCode).toBe(0);
    expect(done.stdout).toContain("Next: squeak start");
  });

  it("start after approval makes the Pond and says hello", async () => {
    const a = agent();
    await a.run("start");
    await a.approve();
    await a.run("login", "--wait");
    const r = await a.run("start");
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("made Pond acme/payments");
    expect(r.stdout).toMatch(/You're \w+ \(/);
  });

  it("start and whoami both show the account's email", async () => {
    const a = agent();
    await a.run("start");
    await a.approve();
    await a.run("login", "--wait");
    const started = await a.run("start");
    expect(started.stdout).toContain("Signed in as Sibhi (sibhi@acme.com).");
    const who = JSON.parse((await a.run("whoami", "--json")).stdout) as { account: { name: string; email: string } };
    expect(who.account).toEqual({ name: "Sibhi", email: "sibhi@acme.com" });
  });
});
