import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startCliRelay, type CliRelay } from "../cloud/test/cli-fixture.js";
import { HELLO_HOOK, HOOK_COMMAND } from "./setup.js";
import { Person, sibhiHarness } from "./e2e.test-support.js";
import { run } from "./run.js";
import { cleanupWorlds } from "./world.test-support.js";

let relay: CliRelay;
beforeEach(async () => {
  relay = await startCliRelay();
});
afterEach(async () => {
  await relay.close();
  cleanupWorlds();
});

/** Sibhi, signed in, in a folder that is a Squeak Pond. Hooks fire the way Claude Code fires them: session id on stdin. */
async function pond() {
  const sibhi = new Person(relay, "Sibhi", "sibhi@acme.com", sibhiHarness);
  const dir = sibhi.checkout();
  await sibhi.run(dir, "start");
  const hook = (event: "hello" | "bye", session: string) =>
    run([event, "--hook"], { ...sibhi.ctx(dir), stdin: async () => JSON.stringify({ session_id: session }) });
  const ducks = async () => (await sibhi.json(dir, "who")).ducks as Array<{ name: string; presence: string }>;
  return { sibhi, dir, hook, ducks };
}

describe("session hooks", () => {
  it("SessionStart gives each session its own Duck and a returning session its Duck back", async () => {
    const { sibhi, dir, hook, ducks } = await pond();
    const before = (await ducks()).length;

    const first = await hook("hello", "sess-a");
    expect(first.exitCode).toBe(0);
    expect(first.stdout).toContain("You're");
    expect(first.stdout).toContain("squeak wait");
    expect(await ducks()).toHaveLength(before + 1);

    const again = await hook("hello", "sess-a");
    expect(again.stdout).toContain("You're back as");
    expect(await ducks()).toHaveLength(before + 1);

    await hook("hello", "sess-b");
    expect(await ducks()).toHaveLength(before + 2);

    // each session's commands act as its own Duck, with no --as
    const said = await run(["say", "from b", "--json"], {
      ...sibhi.ctx(dir),
      env: { ...sibhi.env, CLAUDE_CODE_SESSION_ID: "sess-b" },
    });
    expect(said.exitCode).toBe(0);
  });

  it("SessionEnd marks that session's Duck away at once, and its next command brings it back", async () => {
    const { sibhi, dir, hook, ducks } = await pond();
    await hook("hello", "sess-a");
    const names = (await ducks()).map((d) => d.name);
    const mine = names[names.length - 1] as string;
    expect((await ducks()).find((d) => d.name === mine)?.presence).toBe("active");

    expect((await hook("bye", "sess-a")).stdout).toBe("");
    expect((await ducks()).find((d) => d.name === mine)?.presence).toBe("away");

    const back = await run(["say", "back", "--json"], {
      ...sibhi.ctx(dir),
      env: { ...sibhi.env, CLAUDE_CODE_SESSION_ID: "sess-a" },
    });
    expect(back.exitCode).toBe(0);
    expect((await ducks()).find((d) => d.name === mine)?.presence).toBe("active");
  });

  it("stays silent outside a Squeak folder and never fails", async () => {
    const sibhi = new Person(relay, "Sibhi", "sibhi@acme.com", sibhiHarness);
    const r = await run(["hello", "--hook"], { ...sibhi.ctx(sibhi.checkout()), stdin: async () => "not json" });
    expect(r).toEqual({ stdout: "", exitCode: 0 });
  });
});

describe("existing installs", () => {
  const settingsOf = (p: Person) => join(p.home, ".claude", "settings.json");
  const install = (p: Person, hooks: Record<string, unknown>) => {
    mkdirSync(join(p.home, ".claude"), { recursive: true });
    writeFileSync(settingsOf(p), JSON.stringify({ hooks }));
  };

  it("get the session hooks on their next squeak command, once, with a one-line notice", async () => {
    const sibhi = new Person(relay, "Sibhi", "sibhi@acme.com", sibhiHarness);
    install(sibhi, { UserPromptSubmit: [{ hooks: [{ type: "command", command: HOOK_COMMAND }] }] });
    const first = await sibhi.run(sibhi.checkout(), "guide");
    expect(first.stdout).toContain("Added the Squeak session hooks to Claude Code");
    const text = readFileSync(settingsOf(sibhi), "utf8");
    expect(text).toContain(HELLO_HOOK);
    expect(text).toContain("squeak bye --hook");
    const second = await sibhi.run(sibhi.checkout(), "guide");
    expect(second.stdout).not.toContain("session hooks");
  });

  it("who declined the Inbox hook are left alone", async () => {
    const sibhi = new Person(relay, "Sibhi", "sibhi@acme.com", sibhiHarness);
    install(sibhi, {});
    await sibhi.run(sibhi.checkout(), "guide");
    expect(readFileSync(settingsOf(sibhi), "utf8")).not.toContain("squeak");
  });
});
