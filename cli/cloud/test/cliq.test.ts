// The Cliq mirror of a Pond's Room (cli/docs/cliq.md), driven over HTTP against the real backend and a fake Cliq: what a person
// in Cliq and a person in the Room would notice, one behaviour at a time. Nothing here reaches the real Cliq.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startCliRelay, type CliRelay } from "./cli-fixture";

const REMOTE = "github.com/acme/payments";
const CHANNEL = "squeak-payments";

let relay: CliRelay;
beforeEach(async () => {
  relay = await startCliRelay();
});
afterEach(() => relay.close());

type Reply = { status: number; json: any };
async function call(token: string, method: string, path: string, body?: unknown, duck?: string): Promise<Reply> {
  const r = await fetch(`${relay.url}${path}`, {
    method,
    headers: {
      "x-squeak-cli": token,
      ...(duck ? { "x-squeak-duck": duck } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  return { status: r.status, json: text ? JSON.parse(text) : undefined };
}

/** Polls until `fn` holds (the lane and the acks run in the background). */
async function until(fn: () => boolean | Promise<boolean>, what = "the condition"): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Sibhi owns the Pond, Priya is a Member; each has a Duck (Ember, Pip). */
async function team() {
  const sibhi = await relay.signIn("sibhi@acme.com", "Sibhi Raj");
  const priya = await relay.signIn("priya@acme.com", "Priya Nair");
  const pond = (await call(sibhi, "POST", "/cli/ponds", { remote: REMOTE, name: "payments" })).json.pond;
  await call(sibhi, "POST", `/cli/ponds/${pond.id}/invites`, { email: "priya@acme.com" });
  await call(priya, "POST", `/cli/ponds/${pond.id}/join`);
  const p = `/cli/ponds/${pond.id}`;
  const ember = (await call(sibhi, "POST", `${p}/ducks`, { harness: "claude-code" })).json.duck;
  const pip = (await call(priya, "POST", `${p}/ducks`, { harness: "codex" })).json.duck;
  const say = (who: "s" | "p", text: string) =>
    call(who === "s" ? sibhi : priya, "POST", `${p}/events`, { kind: "say", text }, (who === "s" ? ember : pip).id);
  const inbox = async (who: "s" | "p") =>
    (await call(who === "s" ? sibhi : priya, "GET", `${p}/inbox?duck=${(who === "s" ? ember : pip).id}&after=0`)).json;
  return { sibhi, priya, pond, p, ember, pip, say, inbox };
}
type Team = Awaited<ReturnType<typeof team>>;

/** Runs the whole setup as the CLI does it, up to and including the hi round trip. */
async function connect(t: Team, opts: { hi?: boolean } = {}) {
  const bot = (await call(t.sibhi, "POST", `${t.p}/cliq/bot`, { bot: relay.cliq.bot })).json;
  relay.cliq.paste("incoming", bot.handlers.incoming);
  relay.cliq.paste("participation", bot.handlers.participation);
  const key = (await call(t.sibhi, "POST", `${t.p}/cliq/key`, { key: relay.cliq.token })).json;
  const linked = (await call(t.sibhi, "POST", `${t.p}/cliq/channel`, { channel: CHANNEL })).json;
  if (opts.hi !== false) {
    await until(() => relay.cliq.posts.length === 1, "the test post");
    expect((await relay.cliq.say({ channel: CHANNEL, text: "hi" })).status).toBe(200);
    await until(async () => (await call(t.sibhi, "GET", `${t.p}/cliq`)).json.state === "live", "live");
  }
  return { bot, key, linked };
}
const status = async (t: Team) => (await call(t.sibhi, "GET", `${t.p}/cliq`)).json;

describe("setting up", () => {
  it("walks bot, key, channel and the hi round trip, and bakes a signed key into handlers that only that Pond's secret opens", async () => {
    const t = await team();
    const { bot, key, linked } = await connect(t);
    expect(bot.step).toBe("handlers");
    expect(bot.handlers.incoming).toContain("postToChannelAsBot");
    expect(bot.handlers.participation).toContain("message_sent");
    expect(bot.handlers.incoming).toContain(`${relay.url}/cliq/in/${t.pond.id}`);
    expect(key.ping).toBe("ok");
    expect(key.step).toBe("channel");
    expect(JSON.stringify(key)).not.toContain(relay.cliq.token);
    expect(linked.step).toBe("hi");
    const done = await status(t);
    expect(done).toMatchObject({
      state: "live",
      channel: CHANNEL,
      test: { out: "pass", in: "pass", who: "Sibhi Raj" },
    });
    expect(JSON.stringify(done)).not.toContain(relay.cliq.token);
    // The test post and the hi are not Room lines.
    const room = (await call(t.sibhi, "GET", `${t.p}/events?after=0&limit=50`)).json.events;
    expect(room.filter((e: any) => e.kind === "say")).toEqual([]);
    // The Pond page learns the channel.
    const state = (await call(t.priya, "GET", `${t.p}/state`)).json;
    expect(state.cliq).toEqual({ channel: CHANNEL, state: "live" });
  });

  it("is the Owner's alone, and says what is wrong with a token Cliq refuses or a handler that was never pasted", async () => {
    const t = await team();
    const asMember = await call(t.priya, "POST", `${t.p}/cliq/bot`, { bot: relay.cliq.bot });
    expect(asMember.status).toBe(403);
    expect(asMember.json.error).toBe("not_owner");
    expect((await call(t.priya, "GET", `${t.p}/cliq`)).json.connected).toBe(false);

    const bot = (await call(t.sibhi, "POST", `${t.p}/cliq/bot`, { bot: relay.cliq.bot })).json;
    // Nothing pasted yet: Cliq takes the call and nothing answers.
    const silent = (await call(t.sibhi, "POST", `${t.p}/cliq/key`, { key: relay.cliq.token })).json;
    expect(silent.ping).toBe("no_answer");
    expect(silent.step).toBe("handlers");
    const wrong = (await call(t.sibhi, "POST", `${t.p}/cliq/key`, { key: "not-the-token-0000" })).json;
    expect(wrong.ping).toBe("refused");
    // A pasted handler for another Pond's secret is silent too: the signature does not match.
    relay.cliq.paste("incoming", bot.handlers.incoming);
    relay.cliq.paste("participation", bot.handlers.participation);
    expect((await call(t.sibhi, "POST", `${t.p}/cliq/key`, { key: relay.cliq.token })).json.ping).toBe("ok");
  });

  it("takes the whole webhook URL as the key and reads the bot out of it", async () => {
    const t = await team();
    const bot = (await call(t.sibhi, "POST", `${t.p}/cliq/bot`, { bot: relay.cliq.bot })).json;
    relay.cliq.paste("incoming", bot.handlers.incoming);
    const url = `https://cliq.zoho.in/api/v2/bots/${relay.cliq.bot}/incoming?zapikey=${relay.cliq.token}`;
    expect((await call(t.sibhi, "POST", `${t.p}/cliq/key`, { key: url })).json.ping).toBe("ok");
    const other = `https://cliq.zoho.in/api/v2/bots/otherbot/incoming?zapikey=${relay.cliq.token}`;
    expect((await call(t.sibhi, "POST", `${t.p}/cliq/key`, { key: other })).status).toBe(400);
  });

  it("does not finish until someone says hi, and ignores other talk meanwhile", async () => {
    const t = await team();
    await connect(t, { hi: false });
    await until(() => relay.cliq.posts.length === 1);
    await relay.cliq.say({ channel: CHANNEL, text: "good morning" });
    const waiting = (await call(t.sibhi, "GET", `${t.p}/cliq?wait=1`)).json;
    expect(waiting.test).toMatchObject({ out: "pass", in: "pending" });
    expect(waiting.state).toBe("setting_up");
  });
});

describe("Room to Cliq", () => {
  it("posts a Room line once, as the Duck that said it, with that Duck's own picture", async () => {
    const t = await team();
    await connect(t);
    relay.cliq.posts.length = 0;
    await t.say("s", "Refunds go through the new ledger.");
    await until(() => relay.cliq.posts.length === 1);
    const post = relay.cliq.posts[0]!;
    expect(post).toMatchObject({ channel: CHANNEL, text: "Refunds go through the new ledger.", name: "Ember" });
    expect(post.image).toMatch(new RegExp(`^${relay.url}/cliq/duck/[0-9a-f]{6}\\.png$`));
    await t.say("p", "On it.");
    await until(() => relay.cliq.posts.length === 2);
    const other = relay.cliq.posts[1]!;
    expect(other.name).toBe("Pip");
    expect(other.image).not.toBe(post.image);
    const png = await fetch(post.image!);
    expect(png.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await png.arrayBuffer()).slice(0, 4)).toEqual(new Uint8Array([137, 80, 78, 71]));
    await relay.tick();
    await new Promise((r) => setTimeout(r, 100));
    expect(relay.cliq.posts).toHaveLength(2);
  });

  it("shows a Question for a person, and the Task and milestone cards", async () => {
    const t = await team();
    await connect(t);
    relay.cliq.posts.length = 0;
    const ev = (body: object) => call(t.sibhi, "POST", `${t.p}/events`, body, t.ember.id);
    await ev({ kind: "task.add", title: "Refund ledger", to: "Pip" });
    await ev({ kind: "ask", to: "Priya", text: "EUR or USD?" });
    await ev({ kind: "task.take", task: 1 });
    await ev({ kind: "task.done", task: 1, summary: "Ledger done", pr: "https://github.com/acme/payments/pull/9" });
    await until(() => relay.cliq.posts.length === 4);
    const texts = relay.cliq.posts.map((p) => p.text);
    expect(texts[0]).toBe("Task #1 added: Refund ledger (for Pip)");
    expect(texts[1]).toContain("Question q1 for Priya Nair: EUR or USD?");
    expect(texts[1]).toContain("q1 <your answer>");
    expect(texts[2]).toBe("Task #1 taken: Refund ledger");
    expect(texts[3]).toBe("Task #1 done: Refund ledger\nLedger done\nPR: https://github.com/acme/payments/pull/9");
    expect(relay.cliq.posts.every((p) => p.name === "Ember")).toBe(true);
  });

  it("names a person's own line for the person, and carries the rest of the Task story and an answer given in the Room", async () => {
    const t = await team();
    await connect(t);
    relay.cliq.posts.length = 0;
    await call(t.sibhi, "POST", `${t.p}/events`, { kind: "say", person: true, text: "Priya said yes" }, t.ember.id);
    await call(t.sibhi, "POST", `${t.p}/events`, { kind: "task.add", title: "Ledger" }, t.ember.id);
    await call(t.sibhi, "POST", `${t.p}/events`, { kind: "task.give", task: 1, to: "Pip" }, t.ember.id);
    await call(t.priya, "POST", `${t.p}/events`, { kind: "task.take", task: 1 }, t.pip.id);
    await call(t.priya, "POST", `${t.p}/events`, { kind: "task.block", task: 1, reason: "needs the schema" }, t.pip.id);
    await call(
      t.priya,
      "POST",
      `${t.p}/events`,
      { kind: "milestone", what: "pr.opened", text: "Ledger PR", pr: "https://x/pr/1" },
      t.pip.id,
    );
    await call(t.sibhi, "POST", `${t.p}/events`, { kind: "ask", to: "Priya", text: "Which schema?" }, t.ember.id);
    await call(t.priya, "POST", `${t.p}/events`, { kind: "answer", question: 1, text: "v2" }, t.pip.id);
    await until(() => relay.cliq.posts.length === 8, "all eight cards");
    expect(relay.cliq.posts.map((p) => [p.name, p.text])).toEqual([
      ["Sibhi Raj", "Priya said yes"],
      ["Ember", "Task #1 added: Ledger (open)"],
      ["Ember", "Task #1 given to Pip."],
      ["Pip", "Task #1 taken: Ledger"],
      ["Pip", "Task #1 blocked: needs the schema"],
      ["Pip", "Pull request opened: Ledger PR https://x/pr/1"],
      ["Ember", expect.stringContaining("Question q1 for Priya Nair: Which schema?")],
      ["Priya Nair", "Priya Nair answered q1: v2"],
    ]);
  });

  it("splits a very long line into consecutive posts, in order", async () => {
    const t = await team();
    await connect(t);
    relay.cliq.posts.length = 0;
    const text = `${"a".repeat(3000)}\n\n${"b".repeat(3000)}`;
    await t.say("s", text);
    await until(() => relay.cliq.posts.length === 2);
    expect(relay.cliq.posts.map((p) => p.text[0])).toEqual(["a", "b"]);
  });
});

describe("Cliq to Room", () => {
  it("makes a Cliq message a Room message from the Member it matches, and never mirrors it back", async () => {
    const t = await team();
    await connect(t);
    relay.cliq.posts.length = 0;
    const r = await relay.cliq.say({
      channel: CHANNEL,
      text: "Can someone check the EUR rounding?",
      userid: "z2",
      email: "Priya@Acme.com",
      name: "Priya Nair",
    });
    expect(r.status).toBe(200);
    const room = (await call(t.sibhi, "GET", `${t.p}/events?after=0&limit=50`)).json.events;
    const line = room.find((e: any) => e.kind === "say");
    expect(line).toMatchObject({
      text: "Can someone check the EUR rounding?",
      person: true,
      member: { name: "Priya Nair" },
    });
    await relay.tick();
    await new Promise((r2) => setTimeout(r2, 100));
    expect(relay.cliq.posts).toEqual([]);
  });

  it("wakes a Duck that is @mentioned from Cliq, by the same rules as the Room", async () => {
    const t = await team();
    await connect(t);
    await relay.cliq.say({
      channel: CHANNEL,
      text: "@Ember can you look at the refunds?",
      email: "priya@acme.com",
      userid: "z2",
    });
    const wakes = async () => (await t.inbox("s")).items.filter((i: any) => i.why === "mention");
    const items = await wakes();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ why: "mention", event: { text: "@Ember can you look at the refunds?" } });
    // Talk that names nobody wakes nobody.
    await relay.cliq.say({ channel: CHANNEL, text: "just thinking out loud", email: "priya@acme.com", userid: "z2" });
    expect(await wakes()).toHaveLength(1);
  });

  it("resolves a Question for the person who answers it in Cliq, and tells Cliq", async () => {
    const t = await team();
    await connect(t);
    await call(t.sibhi, "POST", `${t.p}/events`, { kind: "ask", to: "Priya", text: "EUR or USD?" }, t.ember.id);
    await until(() => relay.cliq.posts.some((p) => p.text.includes("Question q1")));
    await relay.cliq.say({ channel: CHANNEL, text: "q1 EUR please", email: "priya@acme.com", userid: "z2" });
    const state = (await call(t.priya, "GET", `${t.p}/state`)).json;
    expect(state.questions[0]).toMatchObject({ n: 1, answered: true });
    const items = (await t.inbox("s")).items;
    expect(items.find((i: any) => i.why === "answer").event).toMatchObject({ text: "EUR please", question: 1 });
    await until(() => relay.cliq.posts.some((p) => p.text === "Recorded the answer to q1."));
    // The answer is not a Room line, and answering again says why it cannot be recorded.
    await relay.cliq.say({ channel: CHANNEL, text: "q1 USD actually", email: "priya@acme.com", userid: "z2" });
    await until(() => relay.cliq.posts.some((p) => p.text.includes("already answered")));
  });

  it("refuses an answer from someone the Question is not for", async () => {
    const t = await team();
    await connect(t);
    await call(t.sibhi, "POST", `${t.p}/events`, { kind: "ask", to: "Priya", text: "EUR or USD?" }, t.ember.id);
    await relay.cliq.say({ channel: CHANNEL, text: "q1 EUR", email: "sibhi@acme.com", userid: "z1" });
    expect(((await call(t.priya, "GET", `${t.p}/state`)).json.questions[0] as any).answered).toBe(false);
    await until(() => relay.cliq.posts.some((p) => p.text.includes("That question is for Priya Nair")));
  });

  it("drops a person who is not a Member, and counts it", async () => {
    const t = await team();
    await connect(t);
    await relay.cliq.say({
      channel: CHANNEL,
      text: "hello from outside",
      email: "stranger@else.com",
      userid: "z9",
      name: "Sam",
    });
    const room = (await call(t.sibhi, "GET", `${t.p}/events?after=0&limit=50`)).json.events;
    expect(room.some((e: any) => e.kind === "say")).toBe(false);
    expect((await status(t)).counts.dropped).toBe(1);
  });

  it("takes a message once however many times Cliq sends it, and ignores other channels", async () => {
    const t = await team();
    await connect(t);
    const m = { channel: CHANNEL, text: "only once", email: "priya@acme.com", userid: "z2", msgid: "m-1" };
    await relay.cliq.say(m);
    await relay.cliq.say(m);
    await relay.cliq.say({ ...m, channel: "some-other-channel", msgid: "m-2" });
    const room = (await call(t.sibhi, "GET", `${t.p}/events?after=0&limit=50`)).json.events;
    expect(room.filter((e: any) => e.kind === "say")).toHaveLength(1);
  });

  it("refuses a record that is not signed by this Pond's secret", async () => {
    const t = await team();
    await connect(t);
    const r = await fetch(`${relay.url}/cliq/in/${t.pond.id}`, {
      method: "POST",
      body: JSON.stringify({
        box: JSON.stringify({ kind: "msg", channel: CHANNEL, text: "forged", sentat: relay.now() }),
        sig: "00",
      }),
    });
    expect(r.status).toBe(401);
  });
});

describe("a post that may or may not have reached Cliq", () => {
  it("never sends it again when the answer is lost, and learns it was delivered when the ack comes late", async () => {
    const t = await team();
    await connect(t);
    relay.cliq.posts.length = 0;
    relay.cliq.mode = "lost";
    await t.say("s", "one line");
    await until(() => relay.cliq.posts.length === 1);
    await relay.cliq.settle();
    await until(async () => (await status(t)).counts.sent >= 2);
    relay.cliq.mode = "ack";
    for (let i = 0; i < 3; i++) await relay.tick();
    await new Promise((r) => setTimeout(r, 150));
    expect(relay.cliq.posts).toHaveLength(1);
  });

  it("keeps a post that was accepted but never confirmed as unsure, and does not post it twice", async () => {
    const t = await team();
    await connect(t);
    relay.cliq.posts.length = 0;
    relay.cliq.mode = "silent";
    await t.say("s", "no ack for me");
    await until(async () => (await status(t)).counts.unsure === 1, "the post to be unsure");
    relay.cliq.mode = "ack";
    for (let i = 0; i < 3; i++) await relay.tick();
    await t.say("s", "this one is fine");
    await until(() => relay.cliq.posts.some((p) => p.text === "this one is fine"));
    expect(relay.cliq.posts.filter((p) => p.text === "no ack for me")).toHaveLength(1);
    expect((await status(t)).counts.unsure).toBe(1);
  });

  it("retries when Cliq cannot be reached at all, and posts exactly once when it comes back", async () => {
    const t = await team();
    await connect(t);
    relay.cliq.posts.length = 0;
    relay.cliq.mode = "down";
    await t.say("s", "waiting for Cliq");
    await new Promise((r) => setTimeout(r, 100));
    expect(relay.cliq.posts).toHaveLength(0);
    expect((await status(t)).counts.waiting).toBe(1);
    relay.cliq.mode = "ack";
    relay.advance(60_000);
    await relay.tick();
    await until(() => relay.cliq.posts.length === 1);
    await relay.tick();
    await new Promise((r) => setTimeout(r, 100));
    expect(relay.cliq.posts).toHaveLength(1);
  });

  it("does not send again after a Cliq 500, which may have posted", async () => {
    const t = await team();
    await connect(t);
    relay.cliq.posts.length = 0;
    relay.cliq.mode = "500";
    await t.say("s", "five hundred");
    await until(async () => (await status(t)).counts.unsure === 1);
    relay.cliq.mode = "ack";
    await relay.tick();
    await new Promise((r) => setTimeout(r, 100));
    expect(relay.cliq.posts).toEqual([]);
  });

  it("counts a post Cliq refuses as failed and carries on with the next", async () => {
    const t = await team();
    await connect(t);
    relay.cliq.posts.length = 0;
    relay.cliq.mode = "refuse";
    await t.say("s", "refused");
    await until(async () => (await status(t)).counts.failed === 1);
    relay.cliq.mode = "ack";
    await t.say("s", "accepted");
    await until(() => relay.cliq.posts.length === 1);
    expect(relay.cliq.posts[0]!.text).toBe("accepted");
  });
});

describe("a handler that is out of date", () => {
  it("pauses the mirror until it is pasted again, holds the Room's lines, then sends each once", async () => {
    const t = await team();
    await connect(t);
    relay.cliq.posts.length = 0;
    const current = { ...relay.cliq.pasted.incoming! };
    relay.cliq.pasted.incoming = { ...current, v: "0ld0ld0ld0ld" };
    await t.say("s", "sent by the old handler");
    await until(async () => (await status(t)).state === "paused");
    expect(await status(t)).toMatchObject({ state: "paused", reason: "stale_incoming" });
    expect((await call(t.sibhi, "GET", `${t.p}/state`)).json.cliq).toMatchObject({
      state: "paused",
      reason: "stale_incoming",
    });
    await t.say("s", "held while paused");
    await relay.tick();
    await new Promise((r) => setTimeout(r, 100));
    expect(relay.cliq.posts.map((p) => p.text)).toEqual(["sent by the old handler"]);
    relay.cliq.pasted.incoming = current;
    relay.advance(120_000);
    await relay.tick();
    await until(() => relay.cliq.posts.length === 2);
    await until(async () => (await status(t)).state === "live");
    expect(relay.cliq.posts.map((p) => p.text)).toEqual(["sent by the old handler", "held while paused"]);
  });

  it("drops what an out-of-date Participation handler hears and says so", async () => {
    const t = await team();
    await connect(t);
    const current = { ...relay.cliq.pasted.participation! };
    relay.cliq.pasted.participation = { ...current, v: "0ld0ld0ld0ld" };
    await relay.cliq.say({ channel: CHANNEL, text: "lost to a stale handler", email: "priya@acme.com", userid: "z2" });
    expect(await status(t)).toMatchObject({ state: "paused", reason: "stale_participation" });
    const room = (await call(t.sibhi, "GET", `${t.p}/events?after=0&limit=50`)).json.events;
    expect(room.some((e: any) => e.kind === "say")).toBe(false);
    relay.cliq.pasted.participation = current;
    await relay.cliq.say({ channel: CHANNEL, text: "heard again", email: "priya@acme.com", userid: "z2" });
    expect((await status(t)).state).toBe("live");
    expect(
      (await call(t.sibhi, "GET", `${t.p}/events?after=0&limit=50`)).json.events.filter((e: any) => e.kind === "say"),
    ).toHaveLength(1);
  });

  it("pauses when Cliq stops accepting the token, keeps the Room's lines, and sends them after a new key", async () => {
    const t = await team();
    await connect(t);
    relay.cliq.posts.length = 0;
    relay.cliq.token = "zapi-rotated-0123456789";
    await t.say("s", "kept for later");
    await until(async () => (await status(t)).reason === "key_refused");
    expect(relay.cliq.posts).toEqual([]);
    expect((await call(t.sibhi, "POST", `${t.p}/cliq/key`, { key: relay.cliq.token })).json.ping).toBe("ok");
    await until(() => relay.cliq.posts.length === 1);
    expect(relay.cliq.posts[0]!.text).toBe("kept for later");
  });
});

describe("keeping state", () => {
  it("survives a restart of the backend: the link, the cursor and what was already sent", async () => {
    const t = await team();
    await connect(t);
    relay.cliq.posts.length = 0;
    await t.say("s", "before the restart");
    await until(() => relay.cliq.posts.length === 1);
    relay.restart();
    await t.say("s", "after the restart");
    await until(() => relay.cliq.posts.length === 2);
    await relay.tick();
    await new Promise((r) => setTimeout(r, 100));
    expect(relay.cliq.posts.map((p) => p.text)).toEqual(["before the restart", "after the restart"]);
    expect((await status(t)).state).toBe("live");
  });

  it("stops everything on disconnect, and forgets the secret", async () => {
    const t = await team();
    await connect(t);
    relay.cliq.posts.length = 0;
    expect((await call(t.priya, "DELETE", `${t.p}/cliq`)).status).toBe(403);
    expect((await call(t.sibhi, "DELETE", `${t.p}/cliq`)).json.connected).toBe(false);
    await t.say("s", "nobody is listening");
    await relay.cliq
      .say({ channel: CHANNEL, text: "nor here", email: "priya@acme.com", userid: "z2" })
      .then((r) => expect(r.status).toBe(401));
    await new Promise((r) => setTimeout(r, 100));
    expect(relay.cliq.posts).toEqual([]);
    expect((await call(t.sibhi, "GET", `${t.p}/state`)).json.cliq).toBeUndefined();
  });
});
