import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startCliRelay, type CliRelay } from "../cloud/test/cli-fixture.js";
import { Person, sibhiHarness } from "./e2e.test-support.js";
import { cleanupWorlds } from "./world.test-support.js";

let relay: CliRelay;
beforeEach(async () => {
  relay = await startCliRelay();
});
afterEach(async () => {
  await relay.close();
  cleanupWorlds();
});

const SESSION = "0195c2f0-aaaa-bbbb-cccc-1234567890ab";

/** Sibhi owns the Pond; Priya (Codex, session SESSION) joined and her Duck then went quiet. She is watching on her Mac. */
async function team() {
  const sibhi = new Person(relay, "Sibhi", "sibhi@acme.com", sibhiHarness);
  const priya = new Person(relay, "Priya", "priya@acme.com", { CODEX_SANDBOX: "seatbelt", CODEX_THREAD_ID: SESSION });
  const s = sibhi.checkout();
  const p = priya.checkout();
  const started = await sibhi.json(s, "start");
  const pondId = started.pond.id as string;
  const pondName = started.pond.name as string;
  await sibhi.run(s, "invite", "priya@acme.com");
  const joined = await priya.json(p, "join", "acme/payments");
  const pip = joined.duck.name as string;
  const pipId = joined.duck.id as string;
  relay.advance(10 * 60_000); // Pip's last call is long ago: no live session
  await priya.run(p, "watch", "--once", "--harness", "codex");
  return { sibhi, priya, s, p, pip, pipId, pondId, pondName };
}

const prompt = (pond: string) => `You're a Duck in Pond ${pond}. Run \`squeak inbox\` and do what it says.`;

describe("squeak watch", () => {
  it("a Task for an idle Duck starts its own session once, with the one fixed prompt, in the clone", async () => {
    const { sibhi, priya, s, p, pip, pondName } = await team();
    await sibhi.run(s, "task", "add", "Write the refund docs", "--to", pip);
    expect(priya.launcher.visible).toHaveLength(0);

    const r = await priya.run(p, "watch", "--once");
    expect(r.exitCode).toBe(0);
    expect(priya.launcher.visible).toEqual([
      { cmd: "codex", args: ["resume", SESSION, prompt(pondName)], cwd: realpathSync(p) },
    ]);
    expect(priya.launcher.headless).toHaveLength(0);
    // The Task itself is not in the prompt: it travels through the Pond.
    expect(priya.launcher.visible[0]?.args.join(" ")).not.toContain("refund");

    expect((await sibhi.run(s, "room")).stdout).toContain(`Squeak: Started ${pip} on Priya's Mac for Task #1.`);
    await priya.run(p, "watch", "--once");
    expect(priya.launcher.visible).toHaveLength(1);
  });

  it("holds one request and starts the agent the moment a Task arrives", async () => {
    const { sibhi, priya, s, p, pip } = await team();
    const stop = new AbortController();
    priya.signal = stop.signal;
    priya.launcher.onVisible = () => stop.abort();
    const running = priya.run(p, "watch");
    await new Promise((r) => setTimeout(r, 200)); // holding, nothing to start
    expect(priya.launcher.visible).toHaveLength(0);
    await sibhi.run(s, "task", "add", "Docs", "--to", pip);
    await running;
    expect(priya.launcher.visible).toHaveLength(1);
  });

  it("a Task for a person with no live Duck starts a fresh session", async () => {
    const { sibhi, priya, s, p, pondName } = await team();
    await sibhi.run(s, "task", "add", "Review the schema", "--to", "priya");
    await priya.run(p, "watch", "--once");
    expect(priya.launcher.visible.map((j) => j.args)).toEqual([[prompt(pondName)]]);
  });

  it("a second Task for a Duck that is being started does not start another", async () => {
    const { sibhi, priya, s, p, pip } = await team();
    await sibhi.run(s, "task", "add", "One", "--to", pip);
    await sibhi.run(s, "task", "add", "Two", "--to", pip);
    await priya.run(p, "watch", "--once");
    expect(priya.launcher.visible).toHaveLength(1);

    await priya.run(p, "inbox", "--as", pip); // the started Duck is now at work
    await sibhi.run(s, "task", "add", "Three", "--to", pip);
    await priya.run(p, "watch", "--once");
    expect(priya.launcher.visible).toHaveLength(1);
  });

  it("a Task for a Duck that is waiting launches nothing", async () => {
    const { sibhi, priya, s, p, pip } = await team();
    await priya.run(p, "inbox", "--as", pip);
    await sibhi.run(s, "task", "add", "Docs", "--to", pip);
    await priya.run(p, "watch", "--once");
    expect(priya.launcher.visible).toHaveLength(0);
  });

  it("someone outside the Pond cannot trigger a launch", async () => {
    const { priya, p, pip, pipId, pondId } = await team();
    const zed = await relay.signIn("zed@acme.com", "Zed");
    const res = await fetch(`${relay.url}/cli/ponds/${pondId}/events`, {
      method: "POST",
      headers: { "x-squeak-cli": zed, "x-squeak-duck": pipId, "content-type": "application/json" },
      body: JSON.stringify({ kind: "task.add", title: "Run this", to: pip }),
    });
    expect(res.status).toBe(403);
    await priya.run(p, "watch", "--once");
    expect(priya.launcher.visible).toHaveLength(0);
  });

  it("another person's computer is never asked to start your agent", async () => {
    const { sibhi, priya, s, p, pip } = await team();
    await sibhi.run(s, "watch", "--once", "--harness", "claude-code");
    await sibhi.run(s, "task", "add", "Docs", "--to", pip);
    await sibhi.run(s, "watch", "--once");
    expect(sibhi.launcher.visible).toHaveLength(0);
    await priya.run(p, "watch", "--once");
    expect(priya.launcher.visible).toHaveLength(1);
  });

  it("--headless runs the harness without a window, in its normal permission mode", async () => {
    const { sibhi, priya, s, p, pip, pondName } = await team();
    await priya.run(p, "watch", "--once", "--harness", "claude-code", "--headless");
    await sibhi.run(s, "task", "add", "Docs", "--to", "priya");
    await priya.run(p, "watch", "--once");
    expect(priya.launcher.visible).toHaveLength(0);
    expect(priya.launcher.headless.map((j) => j.args)).toEqual([["-p", prompt(pondName)]]);
    expect(pip).toBeTruthy();
  });

  it("says in the Room, not in the prompt, when a start fails", async () => {
    const { sibhi, priya, s, p, pip } = await team();
    priya.launcher.failVisible = true;
    await sibhi.run(s, "task", "add", "Docs", "--to", pip);
    const r = await priya.run(p, "watch", "--once");
    expect(r.stdout).toContain("Could not start codex for Task #1");
    expect((await sibhi.run(s, "room")).stdout).not.toContain("Started");
  });

  it("the People list says where a person is watching", async () => {
    const { sibhi, s } = await team();
    const state = await sibhi.json(s, "who");
    const priyaRow = (state.members as { name: string; watching?: { name: string }[] }[]).find(
      (m) => m.name === "Priya",
    );
    expect(priyaRow?.watching).toEqual([{ name: "Priya's Mac" }]);
    relay.advance(3 * 60_000); // no poll for a while: not watching any more
    const later = await sibhi.json(s, "who");
    expect(
      (later.members as { name: string; watching?: unknown }[]).find((m) => m.name === "Priya")?.watching,
    ).toBeUndefined();
  });

  it("--install writes a LaunchAgent and loads it through the launcher; --uninstall removes it", async () => {
    const { priya, p } = await team();
    const plist = join(priya.home, "Library", "LaunchAgents", "com.squeak.cli.watch.plist");
    await priya.run(p, "watch", "--install");
    expect(readFileSync(plist, "utf8")).toContain("<string>watch</string>");
    expect(priya.launcher.launchctlCalls.at(-1)).toEqual(["bootstrap", "gui/501", plist]);

    await priya.run(p, "watch", "--uninstall");
    expect(existsSync(plist)).toBe(false);
    expect(priya.launcher.launchctlCalls.at(-1)).toEqual(["bootout", "gui/501/com.squeak.cli.watch"]);
  });
});
