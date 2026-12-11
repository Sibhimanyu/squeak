// What the first two-person test needed (cli/docs/audits/2026-12-11-first-two-person-test.md), one behaviour at a time.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startCliRelay, type CliRelay } from "../cloud/test/cli-fixture.js";
import { createApi } from "./api.js";
import { defaultCtx } from "./context.js";
import { Person, priyaHarness, sibhiHarness } from "./e2e.test-support.js";
import { gh } from "./git.js";
import { installWithFallback, previousVersion } from "./update.js";
import { cleanupWorlds, makeWorld, tmp } from "./world.test-support.js";

let relay: CliRelay;
beforeEach(async () => {
  relay = await startCliRelay();
});
afterEach(async () => {
  await relay.close();
  cleanupWorlds();
});

async function team() {
  const sibhi = new Person(relay, "Sibhi", "sibhi@acme.com", sibhiHarness);
  const priya = new Person(relay, "Priya", "priya@acme.com", priyaHarness);
  const s = sibhi.checkout();
  const p = priya.checkout();
  await sibhi.json(s, "start");
  await sibhi.run(s, "invite", "priya@acme.com");
  return { sibhi, priya, s, p };
}

describe("listening is part of being in a Pond", () => {
  it("makes `squeak wait` the Next step of start, join and hello for Claude Code, and not for an agent without background commands", async () => {
    const { sibhi, priya, s, p } = await team();
    const started = await sibhi.run(s, "hello", "--as", "Extra");
    expect(started.stdout).toContain("start `squeak wait` now as a BACKGROUND command");
    expect(started.stdout).toMatch(/Next: squeak wait\n/);
    const joined = await priya.run(p, "join", "acme/payments");
    expect(joined.stdout).not.toContain("BACKGROUND command (Bash");
    expect(joined.stdout).toContain("squeak inbox` at the start of every turn");
  });
});

describe("Tasks", () => {
  it("can be given to a person with no Duck yet, and reach their Duck when it arrives", async () => {
    const { sibhi, priya, s, p } = await team();
    await priya.run(p, "join", "acme/payments");
    await priya.run(p, "bye");
    await sibhi.run(s, "task", "add", "Build the garden list", "--to", "Priya");
    await priya.run(p, "hello");
    const inbox = await priya.run(p, "inbox");
    expect(inbox.stdout).toContain("Build the garden list");
    expect(inbox.stdout).toContain("Next: squeak task take 1");
  });

  it("can be edited in place with `task edit`, and the holder's goal follows", async () => {
    const { sibhi, priya, s, p } = await team();
    await priya.run(p, "join", "acme/payments");
    await sibhi.run(s, "task", "add", "Build a gardening app", "--to", "Priya");
    await priya.run(p, "task", "take", "1");
    const edited = await sibhi.run(
      s,
      "task",
      "edit",
      "1",
      "Build a simple web gardening app",
      "--detail",
      "Plain HTML.",
    );
    expect(edited.stdout).toContain("edited Task #1: Build a simple web gardening app");
    const list = await sibhi.json(s, "task", "list");
    expect(list.tasks[0]).toMatchObject({ title: "Build a simple web gardening app", detail: "Plain HTML." });
  });
});

describe("a busy or failing service", () => {
  it("is retried inside the client: a plain 500 or 429 on a read never reaches the agent", async () => {
    const answers = [
      new Response("<html>oops</html>", { status: 500 }),
      new Response("slow down", { status: 429 }),
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    ];
    const w = makeWorld({}, (async () => answers.shift() as Response) as typeof fetch);
    const api = createApi({ ...defaultCtx(), ...w.ctx(w.home), random: () => 0.5 });
    expect((await api.call("GET", "/cli/me")).body).toEqual({ ok: true });
  });

  it("says what happened, with the status, when a write fails and nothing explains it", async () => {
    const w = makeWorld({}, (async () => new Response("<html>", { status: 500 })) as typeof fetch);
    const api = createApi({ ...defaultCtx(), ...w.ctx(w.home) }, "ct.x");
    await expect(api.call("POST", "/cli/ponds", { body: {} })).rejects.toThrow(/HTTP 500/);
  });
});

describe("finding gh", () => {
  it("uses a gh from the usual folders when the PATH has none", async () => {
    const dir = tmp("ghdir");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "gh"), "#!/bin/sh\necho found-it\n");
    chmodSync(join(dir, "gh"), 0o755);
    const w = makeWorld({ PATH: "/usr/bin:/bin", SQUEAK_GH_DIRS: dir });
    const r = await gh(w.ctx(w.home) as never, ["anything"]);
    expect(r).toMatchObject({ ok: true, out: "found-it", missing: false });
  });
});

describe("updating when npm has not caught up", () => {
  it("falls back to the version before the newest when the newest 404s", async () => {
    expect(previousVersion(["0.3.5", "0.3.7", "0.3.6", "0.3.7-beta.1"])).toBe("0.3.6");
    const tried: string[] = [];
    const r = await installWithFallback(
      async (spec) => (tried.push(spec), { ok: spec !== "squeak-cli@latest", text: "404" }),
      async () => ["0.3.5", "0.3.6", "0.3.7"],
    );
    expect(tried).toEqual(["squeak-cli@latest", "squeak-cli@0.3.6"]);
    expect(r).toMatchObject({ ok: true, version: "0.3.6" });
  });
});
