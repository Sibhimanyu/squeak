import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startCliRelay, type CliRelay } from "../cloud/test/cli-fixture.js";
import { Person, priyaHarness, sibhiHarness, writeFile } from "./e2e.test-support.js";
import { cleanupWorlds, sh } from "./world.test-support.js";

let relay: CliRelay;
beforeEach(async () => {
  relay = await startCliRelay();
});
afterEach(async () => {
  await relay.close();
  cleanupWorlds();
});

/** Sibhi made the Pond and invited Priya, who joined. Each has a checkout and one Duck. */
async function team() {
  const sibhi = new Person(relay, "Sibhi", "sibhi@acme.com", sibhiHarness);
  const priya = new Person(relay, "Priya", "priya@acme.com", priyaHarness);
  const s = sibhi.checkout();
  const p = priya.checkout();
  const ember = (await sibhi.json(s, "start")).duck.name as string;
  await sibhi.run(s, "invite", "priya@acme.com");
  const joined = await priya.json(p, "join", "acme/payments");
  const pip = joined.duck.name as string;
  return { sibhi, priya, s, p, ember, pip };
}

describe("invite and join", () => {
  it("says plainly whether the invite email went out, and always gives the paste line", async () => {
    const sibhi = new Person(relay, "Sibhi", "sibhi@acme.com", sibhiHarness);
    const s = sibhi.checkout();
    await sibhi.json(s, "start");
    const sent = await sibhi.run(s, "invite", "priya@acme.com");
    expect(sent.stdout).toContain("Invite emailed to priya@acme.com. You can also send them this line:");
    relay.failMail = true;
    const failed = await sibhi.run(s, "invite", "pip@acme.com");
    expect(failed.stdout).toContain(
      "The invite is saved, but the email couldn't be sent. Send them this line yourself:",
    );
    expect(failed.stdout).toContain("npx -y squeak-cli@latest join github.com/acme/payments");
  });

  it("sends the email and the paste line, and tells Sibhi's Duck when Priya's Duck arrives", async () => {
    const sibhi = new Person(relay, "Sibhi", "sibhi@acme.com", sibhiHarness);
    const priya = new Person(relay, "Priya", "priya@acme.com", priyaHarness);
    const s = sibhi.checkout();
    await sibhi.run(s, "start");
    const inv = await sibhi.run(s, "invite", "priya@acme.com");
    expect(inv.stdout).toContain("npx -y squeak-cli@latest join github.com/acme/payments");
    expect(relay.mails.map((m) => m.to)).toContain("priya@acme.com");

    await priya.run(priya.checkout(), "join", "github.com/acme/payments");
    const inbox = await sibhi.run(s, "inbox");
    expect(inbox.stdout).toMatch(/joined/);
    expect(inbox.stdout).toContain("Priya's Codex");
  });

  it("refuses someone who wasn't invited, and a Member after they are removed", async () => {
    const { sibhi, priya, s, p } = await team();
    const zed = new Person(relay, "Zed", "zed@acme.com", priyaHarness);
    const refused = await zed.run(zed.checkout(), "join", "acme/payments");
    expect(refused.exitCode).toBe(1);
    expect(refused.stdout).toContain("no invite");

    const removed = await sibhi.run(s, "remove", "Priya");
    expect(removed.exitCode).toBe(0);
    const after = await priya.run(p, "say", "still here?");
    expect(after.stdout).toContain("removed you from acme/payments");
  });

  it("does not resend an invite to someone who is already a Member, and lists Members even with no Duck", async () => {
    const { sibhi, priya, s, p } = await team();
    await priya.run(p, "bye");
    const again = await sibhi.run(s, "invite", "priya@acme.com");
    expect(again.exitCode).toBe(0);
    expect(again.stdout).toContain("Priya is already a Member of acme/payments");
    const who = await sibhi.run(s, "who");
    expect(who.stdout).toContain("Priya (Member): no Duck right now");
    const invites = await sibhi.run(s, "invites");
    expect(invites.stdout).toContain("No invites waiting");
    expect(invites.stdout).toContain("Members: Sibhi (Owner), Priya (Member).");
  });

  it("lists and cancels invites", async () => {
    const sibhi = new Person(relay, "Sibhi", "sibhi@acme.com", sibhiHarness);
    const s = sibhi.checkout();
    await sibhi.run(s, "start");
    await sibhi.run(s, "invite", "priya@acme.com");
    expect((await sibhi.json(s, "invites")).invites).toHaveLength(1);
    await sibhi.run(s, "uninvite", "priya@acme.com");
    expect((await sibhi.json(s, "invites")).invites).toHaveLength(0);
    const priya = new Person(relay, "Priya", "priya@acme.com", priyaHarness);
    expect((await priya.run(priya.checkout(), "join", "acme/payments")).exitCode).toBe(1);
  });
});

describe("hello and the goal", () => {
  it("points a Duck with no goal at squeak goal, and stops once it has one", async () => {
    const { sibhi, s, ember } = await team();
    const again = await sibhi.run(s, "hello", "--as", ember);
    expect(again.stdout).toContain('squeak goal "<what you\'re doing>"');
    await sibhi.run(s, "goal", "Add refunds", "--as", ember);
    const later = await sibhi.run(s, "hello", "--as", ember);
    expect(later.stdout).not.toContain("squeak goal");
    const second = await sibhi.run(s, "hello", "--harness", "codex", "--goal", "Fix tests");
    expect(second.stdout).not.toContain("squeak goal");
  });
});

describe("two Ducks in one folder", () => {
  it("need --as once there are two, and each speaks as itself", async () => {
    const { sibhi, s, ember } = await team();
    const second = (await sibhi.json(s, "hello", "--harness", "codex")).duck.name as string;
    const blocked = await sibhi.run(s, "say", "hi");
    expect(blocked.exitCode).toBe(1);
    expect(blocked.stdout).toContain("--as <name>");
    expect((await sibhi.run(s, "say", "from the second", "--as", second)).stdout).toContain(
      `${second} (Sibhi's Codex): from the second`,
    );
    expect((await sibhi.run(s, "say", "from the first", "--as", ember)).stdout).toContain(
      `${ember} (Sibhi's Claude Code)`,
    );
  });
});

describe("Tasks", () => {
  it("are given, taken, blocked and finished, and the other Duck hears about each", async () => {
    const { sibhi, priya, s, p, ember, pip } = await team();
    const added = await sibhi.json(s, "task", "add", "Build the web button", "--to", pip);
    expect(added.event.kind).toBe("task.add");

    const inbox = await priya.run(p, "inbox");
    expect(inbox.stdout).toContain("Build the web button");
    expect(inbox.stdout).toContain("Next: squeak task take 1");

    await priya.run(p, "task", "take", "1");
    await priya.run(p, "task", "block", "1", "Waiting on the design tokens");
    let list = await sibhi.json(s, "task", "list");
    expect(list.tasks[0]).toMatchObject({ n: 1, state: "blocked", reason: "Waiting on the design tokens" });

    await priya.run(p, "task", "take", "1");
    // Done means committed and pushed: uncommitted work, then unpushed work, are refused with the step to take.
    writeFile(join(p, "button.ts"), "export {};\n");
    const dirty = await priya.run(p, "task", "done", "1", "--summary", "Button shipped");
    expect(dirty.exitCode).toBe(1);
    expect(dirty.stdout).toContain("1 file isn't committed (button.ts)");
    expect(dirty.stdout).toContain("Next: git add -A && git commit");
    sh(p, "add", "-A");
    sh(p, "commit", "-q", "-m", "button");
    const unpushed = await priya.run(p, "task", "done", "1", "--summary", "Button shipped");
    expect(unpushed.exitCode).toBe(1);
    expect(unpushed.stdout).toContain("branch main isn't pushed");
    expect(unpushed.stdout).toContain("Next: git push -u origin HEAD");
    sh(p, "update-ref", "refs/remotes/origin/main", "HEAD"); // what a push does to the local record of the remote
    const done = await priya.run(
      p,
      "task",
      "done",
      "1",
      "--pr",
      "https://github.com/acme/payments/pull/7",
      "--summary",
      "Button shipped",
    );
    expect(done.stdout).toContain("Button shipped");
    list = await sibhi.json(s, "task", "list", "--state", "done");
    expect(list.tasks[0].pr).toBe("https://github.com/acme/payments/pull/7");
    expect(list.tasks[0].branch).toBe("main");

    const heard = await sibhi.run(s, "inbox");
    expect(heard.stdout).toContain(`${pip} (Priya's Codex) finished Task #1`);
    expect(ember).toBeTruthy();
  });

  it("split into smaller Tasks under the parent", async () => {
    const { sibhi, s } = await team();
    await sibhi.run(s, "task", "add", "Refunds");
    await sibhi.run(s, "task", "split", "1", "Route", "Tests");
    const list = await sibhi.json(s, "task", "list");
    expect(list.tasks.map((t: { parent?: number }) => t.parent ?? 0)).toEqual([0, 1, 1]);
  });

  it("go to the Duck whose claimed paths match when nobody is named", async () => {
    const { sibhi, priya, s, p, pip } = await team();
    await sibhi.run(s, "claim", "src/api/**");
    await priya.run(p, "claim", "web/**");
    const r = await sibhi.run(s, "task", "add", "Fix the button", "--paths", "web/button.tsx");
    expect(r.stdout).toContain(`Routed to ${pip} by claimed paths`);
    const heard = await priya.run(p, "inbox");
    expect(heard.stdout).toContain("Fix the button");
  });
});

describe("the Board and claims", () => {
  it("points an overlap warning at the overlap playbook", async () => {
    const { sibhi, priya, s, p } = await team();
    await sibhi.run(s, "claim", "src/api/**");
    const over = await priya.run(p, "claim", "src/api/refunds/**");
    expect(over.stdout).toMatch(/Next: .*squeak guide overlap\n$/);
  });

  it("warns both ways, by name, when a claim lands on another Duck's paths", async () => {
    const { sibhi, priya, s, p, ember, pip } = await team();
    await sibhi.run(s, "claim", "src/api/**", "--goal", "Add refunds");
    const over = await priya.run(p, "claim", "src/api/refunds/**");
    expect(over.stdout).toContain(`${ember} (Sibhi's Claude Code)`);
    expect(over.stdout).toContain("Agree in the Room");

    const check = await priya.run(p, "check", "src/api/x.ts");
    expect(check.stdout).toContain(ember);
    const clear = await priya.run(p, "check", "web/x.ts");
    expect(clear.stdout).toContain("not claimed by anyone else");

    const heard = await sibhi.run(s, "inbox");
    expect(heard.stdout).toContain(`${pip} (Priya's Codex) claimed`);

    const board = await sibhi.run(s, "board");
    expect(board.stdout).toContain("goal: Add refunds");
    expect(board.stdout).toContain("claims src/api/**");
  });

  it("shows the branch and changed files from Git on the Board", async () => {
    const { sibhi, s } = await team();
    const { writeFile } = await import("./e2e.test-support.js");
    const { join } = await import("node:path");
    const { sh } = await import("./world.test-support.js");
    sh(s, "checkout", "-q", "-b", "refunds");
    writeFile(join(s, "refunds.ts"), "export {}\n");
    const board = await sibhi.run(s, "board");
    expect(board.stdout).toContain("branch refunds");
    expect(board.stdout).toContain("1 file changed");
  });
});

describe("the Inbox", () => {
  it("--wait returns as soon as a teammate mentions you", async () => {
    const { sibhi, priya, s, p, ember, pip } = await team();
    await priya.run(p, "inbox"); // catch up
    await sibhi.run(s, "inbox");
    const waiting = sibhi.run(s, "inbox", "--wait", "120"); // one request, held open by the relay
    await new Promise((resolve) => setTimeout(resolve, 150));
    await priya.run(p, "say", `@${ember} the API is yours`);
    const r = await waiting;
    expect(r.stdout).toContain(`${pip} (Priya's Codex) mentioned you: @${ember} the API is yours`);
  });

  it("squeak wait sleeps through unrelated Room talk and wakes on a mention, then a second wait is refused while one runs", async () => {
    const { sibhi, priya, s, p, ember, pip } = await team();
    await sibhi.run(s, "inbox");
    const waiting = sibhi.run(s, "wait");
    let woke = false;
    void waiting.then(() => (woke = true));
    await new Promise((resolve) => setTimeout(resolve, 150));
    await priya.run(p, "say", "just thinking out loud");
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(woke).toBe(false);
    const second = await sibhi.run(s, "wait");
    expect(second.stdout).toContain("already running");
    await priya.run(p, "say", `@${ember.toLowerCase()} the API is yours`);
    const r = await waiting;
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain(`${pip} (Priya's Codex) mentioned you: @${ember.toLowerCase()} the API is yours`);
    expect(r.stdout).toContain("then run squeak wait again");
  });

  it("--wait gives up quietly when nothing arrives", async () => {
    const { sibhi, s, ember } = await team();
    await sibhi.run(s, "inbox");
    const r = await sibhi.run(s, "inbox", "--wait", "1");
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain(`Nothing new for ${ember} after 1s`);
  });

  it("shows only what is new each time", async () => {
    const { sibhi, priya, s, p, ember } = await team();
    await priya.run(p, "say", `@${ember} one`);
    expect((await sibhi.json(s, "inbox")).items.length).toBeGreaterThan(0);
    expect((await sibhi.json(s, "inbox")).items).toHaveLength(0);
  });

  it("feeds the agent hook once, then stays silent", async () => {
    const { sibhi, priya, s, p, ember } = await team();
    await sibhi.run(s, "inbox");
    await priya.run(p, "say", `@${ember} look at this`);
    const first = await sibhi.run(s, "inbox", "--hook");
    expect(first.exitCode).toBe(0);
    expect(first.stdout).toContain("look at this");
    expect((await sibhi.run(s, "inbox", "--hook")).stdout).toBe("");
  });

  it("pauses Ducks waking each other after 8 in a row, until a person speaks", async () => {
    const { sibhi, priya, s, p, ember, pip } = await team();
    let paused = false;
    for (let i = 0; i < 6 && !paused; i++) {
      const a = await sibhi.json(s, "say", `@${pip} ping ${i}`);
      const b = await priya.json(p, "say", `@${ember} pong ${i}`);
      paused = [...a.warnings, ...b.warnings].some((w: { kind: string }) => w.kind === "paused");
    }
    expect(paused).toBe(true);
    await sibhi.json(s, "say", `@${pip} the person says go on`, "--person");
    const after = await sibhi.json(s, "say", `@${pip} carrying on`);
    expect(after.warnings.some((w: { kind: string }) => w.kind === "paused")).toBe(false);
  });
});

describe("questions for a person", () => {
  it("reach that person's Duck first, and the answer goes back to the Duck that asked", async () => {
    const { sibhi, priya, s, p, ember, pip } = await team();
    await sibhi.run(s, "say", `@${pip} when you can`);
    await sibhi.run(s, "ask", "@priya", "Ship the migration today?");
    const inbox = await priya.json(p, "inbox");
    expect(inbox.items[0].why).toBe("question");

    const waiting = await sibhi.run(s, "board");
    expect(waiting.stdout).toContain("waiting for an answer");

    await priya.run(p, "answer", "q1", "Yes, ship it");
    const back = await sibhi.run(s, "inbox");
    expect(back.stdout).toContain("answered your question q1: Yes, ship it");
    expect(ember).toBeTruthy();
  });
});

describe("away and goodbye", () => {
  it("shows a quiet Duck as away, and gives an abandoned Duck's Tasks back after a day", async () => {
    const { sibhi, priya, s, p, pip } = await team();
    await priya.run(p, "task", "add", "Docs");
    await priya.run(p, "task", "take", "1");
    relay.advance(16 * 60_000);
    await sibhi.run(s, "say", "still here");
    expect((await sibhi.run(s, "who")).stdout).toMatch(new RegExp(`${pip} .*away`));

    relay.advance(25 * 3_600_000);
    const list = await sibhi.json(s, "task", "list");
    expect(list.tasks[0].state).toBe("open");
  });

  it("goodbye returns the Duck's Tasks to open and clears its claim", async () => {
    const { priya, sibhi, s, p } = await team();
    await priya.run(p, "task", "add", "Docs");
    await priya.run(p, "task", "take", "1");
    await priya.run(p, "claim", "docs/**");
    const bye = await priya.run(p, "bye");
    expect(bye.exitCode).toBe(0);
    expect((await sibhi.json(s, "task", "list")).tasks[0].state).toBe("open");
    expect((await sibhi.run(s, "board")).stdout).not.toContain("docs/**");
    const then = await priya.run(p, "say", "hello?");
    expect(then.stdout).toContain("hello");
  });
});

describe("view", () => {
  it("shows the Board, Tasks and Room in one frame that fits 80 columns", async () => {
    const { sibhi, priya, s, p, pip } = await team();
    await priya.run(
      p,
      "task",
      "add",
      "Build the button with a very long title that goes on and on and on and on forever",
    );
    await priya.run(p, "task", "take", "1");
    await sibhi.run(s, "say", `@${pip} go`);
    const r = await sibhi.run(s, "view", "--once");
    expect(r.exitCode).toBe(0);
    for (const line of r.stdout.split("\n")) expect(line.length).toBeLessThanOrEqual(80);
    expect(r.stdout).toContain("Board");
    expect(r.stdout).toContain("Tasks");
    expect(r.stdout).toContain("Room");
    expect(r.stdout).toContain(pip);
  });
});

describe("sign out", () => {
  it("forgets the account on this machine", async () => {
    const { sibhi, s } = await team();
    expect((await sibhi.run(s, "whoami")).stdout).toContain("Signed in as Sibhi");
    await sibhi.run(s, "logout");
    const r = await sibhi.run(s, "board");
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toContain("not signed in");
  });
});
