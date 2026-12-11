import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startCliRelay, type CliRelay } from "../cloud/test/cli-fixture.js";
import { Person, priyaHarness, sibhiHarness } from "./e2e.test-support.js";
import { cleanupWorlds, tmp } from "./world.test-support.js";

let relay: CliRelay;
beforeEach(async () => {
  relay = await startCliRelay();
});
afterEach(async () => {
  await relay.close();
  cleanupWorlds();
});

/** A stand-in for GitHub's `gh` that logs every call. */
function fakeGh(): { path: string; calls: () => string } {
  const dir = tmp("gh");
  const log = join(dir, "calls.log");
  const path = join(dir, "gh");
  writeFileSync(path, `#!/bin/sh\necho "$@" >> "${log}"\nexit 0\n`);
  chmodSync(path, 0o755);
  writeFileSync(log, "");
  return { path, calls: () => readFileSync(log, "utf8") };
}

async function team() {
  const sibhi = new Person(relay, "Sibhi", "sibhi@acme.com", sibhiHarness);
  const priya = new Person(relay, "Priya", "priya@acme.com", priyaHarness);
  const s = sibhi.checkout();
  const p = priya.checkout();
  await sibhi.json(s, "start");
  await sibhi.run(s, "invite", "priya@acme.com");
  await priya.json(p, "join", "acme/payments");
  return { sibhi, priya, s, p };
}

describe("removing a Member", () => {
  it("sends their Tasks back to open and says so once in the Room", async () => {
    const { sibhi, priya, s, p } = await team();
    await priya.run(p, "task", "add", "Docs");
    await priya.run(p, "task", "add", "Tests");
    await priya.run(p, "task", "take", "1");
    await priya.run(p, "task", "take", "2");
    const removed = await sibhi.run(s, "remove", "Priya");
    expect(removed.exitCode).toBe(0);
    expect(removed.stdout).toContain("Their Ducks left, and their Tasks are open again.");
    const tasks = (await sibhi.json(s, "task", "list")).tasks as { state: string }[];
    expect(tasks.map((t) => t.state)).toEqual(["open", "open"]);
    const room = await sibhi.json(s, "room");
    const notices = (room.events as { text?: string }[]).filter((e) => e.text?.includes("was removed"));
    expect(notices.map((e) => e.text)).toEqual(["Priya was removed; Tasks #1, #2 are open again."]);
  });

  it("tells the removed person's agent, exits 0, and the folder forgets the Pond", async () => {
    const { sibhi, priya, s, p } = await team();
    await sibhi.run(s, "remove", "Priya");
    const r = await priya.run(p, "say", "still here?");
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain(
      "Sibhi removed you from acme/payments. Stop working on it for this Pond; tell your person.",
    );
    const json = await priya.run(p, "say", "again");
    expect(json.exitCode).toBe(1);
    expect(json.stdout).toContain("You haven't said hello in this folder yet.");
  });

  it("wakes a running squeak wait with removed_from_pond", async () => {
    const { sibhi, priya, s, p } = await team();
    await priya.run(p, "inbox");
    const waiting = priya.run(p, "wait", "--json");
    await new Promise((resolve) => setTimeout(resolve, 150));
    await sibhi.run(s, "remove", "Priya");
    const r = await waiting;
    expect(r.exitCode).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ error: "removed_from_pond" });
  });

  it("asks the Owner's agent to remove their GitHub access too", async () => {
    const { sibhi, priya, s, p } = await team();
    await priya.run(p, "github", "@priya-gh");
    const removed = await sibhi.run(s, "remove", "Priya");
    expect(removed.stdout).toContain(
      "Also remove @priya-gh from acme/payments on GitHub? If yes: `squeak access remove @priya-gh`.",
    );
  });
});

describe("squeak access remove", () => {
  it("removes the collaborator on GitHub", async () => {
    const { sibhi, s } = await team();
    const gh = fakeGh();
    sibhi.env["SQUEAK_GH"] = gh.path;
    const r = await sibhi.run(s, "access", "remove", "@priya-gh");
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("Removed @priya-gh from acme/payments on GitHub.");
    expect(gh.calls()).toContain("api -X DELETE repos/acme/payments/collaborators/priya-gh");
  });
});
