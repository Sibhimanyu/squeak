// `squeak cliq`: the guided setup of the two-way Zoho Cliq mirror, as an agent runs it and a person sees it, against the real
// backend and a fake Cliq (cli/cloud/test/fake-cliq.ts). One step per output, each ending on the one command to run next.
import { readFileSync, statSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startCliRelay, type CliRelay } from "../cloud/test/cli-fixture.js";
import { Person, priyaHarness, sibhiHarness } from "./e2e.test-support.js";
import { cleanupWorlds } from "./world.test-support.js";

let relay: CliRelay;
beforeEach(async () => {
  relay = await startCliRelay();
});
afterEach(async () => {
  await relay.close();
  cleanupWorlds();
});

const CHANNEL = "squeak-payments";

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

const nextOf = (stdout: string) => stdout.split("\n").filter((l) => l.startsWith("Next: "));
const between = (stdout: string, name: string) =>
  stdout.split(`----- BEGIN ${name} -----\n`)[1]!.split(`\n----- END ${name} -----`)[0]!;

/** Walks the setup as the agent would, pasting what the person pastes, up to the point where hi is to be said. */
async function toHi(t: Awaited<ReturnType<typeof team>>) {
  const one = await t.sibhi.run(t.s, "cliq", "connect");
  const two = await t.sibhi.run(t.s, "cliq", "connect", "--bot", relay.cliq.bot);
  relay.cliq.paste("incoming", between(two.stdout, "Incoming Webhook Handler"));
  const three = await t.sibhi.run(t.s, "cliq", "connect", "--handler", "participation");
  relay.cliq.paste("participation", between(three.stdout, "Participation Handler"));
  const four = await t.sibhi.run(t.s, "cliq", "connect", "--key", relay.cliq.token);
  const five = await t.sibhi.run(t.s, "cliq", "connect", "--channel", CHANNEL);
  return { one, two, three, four, five };
}

describe("squeak cliq connect", () => {
  it("guides one step per output, each ending on the one command to run next, and ends on PASS after the hi round trip", async () => {
    const t = await team();
    const { one, two, three, four, five } = await toHi(t);
    expect(one.stdout).toContain("step 1 of 5");
    expect(one.stdout).toContain("Only they can click");
    expect(nextOf(one.stdout)).toEqual(["Next: squeak cliq connect --bot <unique-name>"]);
    expect(two.stdout).toContain("step 2 of 5, handler 1 of 2");
    expect(nextOf(two.stdout)).toEqual(["Next: squeak cliq connect --handler participation"]);
    expect(three.stdout).toContain("handler 2 of 2");
    expect(three.stdout).toContain("step 3");
    expect(nextOf(three.stdout)).toEqual(["Next: squeak cliq connect --key <token>"]);
    expect(four.stdout).toContain("step 4 of 5");
    expect(nextOf(four.stdout)).toEqual(["Next: squeak cliq connect --channel <unique-name>"]);
    expect(five.stdout).toContain("step 5 of 5: say hi");
    expect(nextOf(five.stdout)).toEqual(["Next: squeak cliq connect --check"]);
    // The token is never printed back, anywhere.
    for (const r of [one, two, three, four, five]) expect(r.stdout).not.toContain(relay.cliq.token);

    await relay.cliq.say({ channel: CHANNEL, text: "hi" });
    const done = await t.sibhi.run(t.s, "cliq", "connect", "--check");
    expect(done.exitCode).toBe(0);
    expect(done.stdout).toContain("PASS: both directions work.");
    expect(done.stdout).toContain(`Squeak posted in #${CHANNEL} as the bot, and heard "hi" from Sibhi Raj`);
    expect(nextOf(done.stdout)).toEqual(["Next: squeak cliq status"]);
    const status = await t.sibhi.run(t.s, "cliq", "status");
    expect(status.stdout).toContain(`Cliq: live. The Room of`);
    expect(status.stdout).toContain(`#${CHANNEL}`);
  });

  it("makes the handler easy to copy: on the clipboard, in a private file, and between plain markers", async () => {
    const t = await team();
    await t.sibhi.run(t.s, "cliq", "connect");
    const two = await t.sibhi.run(t.s, "cliq", "connect", "--bot", relay.cliq.bot);
    const code = between(two.stdout, "Incoming Webhook Handler");
    expect(t.sibhi.clipboard).toBe(code);
    expect(two.stdout).toContain("It is on your person's clipboard now.");
    expect(code).toContain("hmacsha256(");
    expect(code).toContain(`${relay.url}/cliq/in/`);
    const json = await t.sibhi.json<{ file: string }>(t.s, "cliq", "connect", "--handler", "incoming");
    expect(readFileSync(json.file, "utf8").trim()).toBe(code);
    expect(statSync(json.file).mode & 0o777).toBe(0o600);
  });

  it("is the Owner's alone", async () => {
    const t = await team();
    const r = await t.priya.run(t.p, "cliq", "connect");
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toContain("Only the Pond's Owner can connect Cliq.");
    expect((await t.priya.run(t.p, "cliq", "connect", "--bot", "squeakpond")).stdout).toContain(
      "Only the Pond's Owner",
    );
  });

  it("says what to do when the handler was not saved, then when it was", async () => {
    const t = await team();
    await t.sibhi.run(t.s, "cliq", "connect");
    const two = await t.sibhi.run(t.s, "cliq", "connect", "--bot", relay.cliq.bot);
    const noHandler = await t.sibhi.run(t.s, "cliq", "connect", "--key", relay.cliq.token);
    expect(noHandler.stdout).toContain("did not answer");
    expect(nextOf(noHandler.stdout)).toEqual([
      "Next: squeak cliq connect --handler incoming",
      "Next: squeak cliq connect --test",
    ]);
    relay.cliq.paste("incoming", between(two.stdout, "Incoming Webhook Handler"));
    const fixed = await t.sibhi.run(t.s, "cliq", "connect", "--test");
    expect(fixed.stdout).toContain("step 4 of 5");
    const wrong = await t.sibhi.run(t.s, "cliq", "connect", "--key", "a-token-for-nothing-0");
    expect(wrong.stdout).toContain("did not accept that token");
  });

  it("answers FAIL with the likely cause when nobody said hi, and when the bot is not in the channel", async () => {
    const t = await team();
    await toHi(t);
    const silent = await t.sibhi.run(t.s, "cliq", "connect", "--check");
    expect(silent.exitCode).toBe(1);
    expect(silent.stdout).toContain('FAIL (Cliq to Squeak): Squeak has not heard "hi"');
    expect(silent.stdout).toContain("Listen to messages");
    expect(nextOf(silent.stdout)).toEqual(["Next: squeak cliq connect --check"]);

    relay.cliq.mode = "refuse";
    await t.sibhi.run(t.s, "cliq", "connect", "--channel", CHANNEL);
    const refused = await t.sibhi.run(t.s, "cliq", "connect", "--check");
    expect(refused.exitCode).toBe(1);
    expect(refused.stdout).toContain("FAIL (Squeak to Cliq): Cliq did not take the test post");
    expect(nextOf(refused.stdout)).toEqual([`Next: squeak cliq connect --channel ${CHANNEL}`]);
  });

  it("pauses with a clear Next to paste the handler again when it is out of date", async () => {
    const t = await team();
    await toHi(t);
    await relay.cliq.say({ channel: CHANNEL, text: "hi" });
    expect((await t.sibhi.run(t.s, "cliq", "connect", "--check")).stdout).toContain("PASS");
    relay.cliq.pasted.participation!.v = "0ld0ld0ld0ld";
    await relay.cliq.say({ channel: CHANNEL, text: "anyone there?", email: "priya@acme.com" });
    const status = await t.sibhi.run(t.s, "cliq", "status");
    expect(status.stdout).toContain("Cliq: PAUSED. The Participation handler in Cliq is out of date.");
    expect(nextOf(status.stdout)).toEqual(["Next: squeak cliq connect --handler participation"]);
  });
});

describe("squeak cliq status and disconnect", () => {
  it("says when nothing is connected, and forgets everything on disconnect", async () => {
    const t = await team();
    expect((await t.sibhi.run(t.s, "cliq", "status")).stdout).toContain("Cliq: not connected.");
    await toHi(t);
    await relay.cliq.say({ channel: CHANNEL, text: "hi" });
    await t.sibhi.run(t.s, "cliq", "connect", "--check");
    const gone = await t.sibhi.run(t.s, "cliq", "disconnect");
    expect(gone.stdout).toContain("Disconnected.");
    expect(gone.stdout).toContain("forgot the bot's token and signing key");
    expect((await t.sibhi.run(t.s, "cliq", "status")).stdout).toContain("Cliq: not connected.");
  });

  it("refuses a command it does not know, with what to run", async () => {
    const t = await team();
    const r = await t.sibhi.run(t.s, "cliq", "fly");
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toContain("connect, status or disconnect");
  });
});
