// The Squeak CLI's relay routes (cli/docs/api.md), driven over HTTP against the real handler with in-memory stores: what a
// person or their agent would notice, one behaviour at a time.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LOGOUT_BASE, startCliRelay, userIdOf, WEB_ORIGIN, type CliRelay } from "./cli-fixture";

const REMOTE = "github.com/acme/payments";
const HOUR = 60 * 60 * 1000;

let relay: CliRelay;
beforeEach(async () => {
  relay = await startCliRelay();
});
afterEach(() => relay.close());

type Reply = { status: number; json: any; headers: Headers };
async function call(token: string | null, method: string, path: string, body?: unknown, duck?: string): Promise<Reply> {
  const r = await fetch(`${relay.url}${path}`, {
    method,
    headers: {
      ...(token ? { "x-squeak-cli": token } : {}),
      ...(duck ? { "x-squeak-duck": duck } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  return { status: r.status, json: text ? JSON.parse(text) : undefined, headers: r.headers };
}

/** Sibhi owns a Pond for REMOTE; Priya is invited and has joined. Each has one Duck. */
async function team() {
  const sibhi = await relay.signIn("sibhi@acme.com", "Sibhi Raj");
  const priya = await relay.signIn("priya@acme.com", "Priya Nair");
  const pond = (await call(sibhi, "POST", "/cli/ponds", { remote: REMOTE, name: "payments" })).json.pond;
  await call(sibhi, "POST", `/cli/ponds/${pond.id}/invites`, { email: "priya@acme.com" });
  await call(priya, "POST", `/cli/ponds/${pond.id}/join`);
  const p = `/cli/ponds/${pond.id}`;
  const ember = (await call(sibhi, "POST", `${p}/ducks`, { harness: "claude-code", intent: "api work" })).json.duck;
  const pip = (await call(priya, "POST", `${p}/ducks`, { harness: "codex" })).json.duck;
  const ev = (who: "s" | "p", body: object) =>
    call(who === "s" ? sibhi : priya, "POST", `${p}/events`, body, (who === "s" ? ember : pip).id);
  const inbox = async (who: "s" | "p", after = 0) =>
    (await call(who === "s" ? sibhi : priya, "GET", `${p}/inbox?duck=${(who === "s" ? ember : pip).id}&after=${after}`))
      .json;
  const state = async () => (await call(sibhi, "GET", `${p}/state`, undefined, ember.id)).json;
  return { sibhi, priya, pond, p, ember, pip, ev, inbox, state };
}

describe("signing in the CLI from a browser", () => {
  it("is pending until approved, hands out the token once, and refuses a stale or wrong request", async () => {
    const start = (await call(null, "POST", "/cli/signin")).json;
    expect(start.code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(start.url).toBe(`${relay.signInUrl}/approve?request=${start.request}`);
    expect((await call(null, "GET", `/cli/signin/${start.request}`)).status).toBe(202);

    // nobody signed in: straight to Catalyst's own login, and a post is refused
    const toLogin = await fetch(start.url, { redirect: "manual" });
    expect(toLogin.status).toBe(302);
    expect(toLogin.headers.get("location")).toMatch(/^\/__catalyst\/auth\/login\?redirect_url=/);
    expect(
      (await fetch(start.url, { method: "POST", body: new URLSearchParams({ request: start.request }) })).status,
    ).toBe(401);
    expect((await call(null, "GET", `/cli/signin/${start.request}`)).status).toBe(202);

    // signed in: one confirm naming the code, then done
    relay.browserSession({ email: "priya@acme.com", name: "Priya Nair" });
    const confirm = await (await fetch(start.url)).text();
    expect(confirm).toContain("Sign in the Squeak CLI");
    expect(confirm).toContain(start.code);
    expect(confirm).toContain("Signed in as priya@acme.com");
    expect(confirm).toContain("/account/logout?return=");
    expect(confirm).toContain("Approve");
    // a post that does not carry this person's own confirm token approves nothing
    const forged = await fetch(start.url, {
      method: "POST",
      body: new URLSearchParams({ request: start.request, token: "x" }),
    });
    expect(forged.status).toBe(400);
    expect((await call(null, "GET", `/cli/signin/${start.request}`)).status).toBe(202);
    expect(await relay.approveInBrowser(start.url)).toContain("Signed in. You can go back to your agent.");

    const done = await call(null, "GET", `/cli/signin/${start.request}`);
    expect(done.status).toBe(200);
    expect(done.json).toMatchObject({ state: "done", email: "priya@acme.com", name: "Priya Nair" });
    expect((await call(done.json.token, "GET", "/cli/me")).json).toMatchObject({
      email: "priya@acme.com",
      name: "Priya Nair",
    });
    // handed out once, then gone
    expect((await call(null, "GET", `/cli/signin/${start.request}`)).status).toBe(410);

    // an unapproved request dies after ten minutes
    const stale = (await call(null, "POST", "/cli/signin")).json;
    relay.advance(11 * 60 * 1000);
    const late = await call(null, "GET", `/cli/signin/${stale.request}`);
    expect(late.status).toBe(410);
    expect(late.json.error).toBe("expired");
  });

  it("does not take no token, a bad one or an expired one", async () => {
    expect((await call(null, "GET", "/cli/me")).json.error).toBe("not_signed_in");
    expect((await call("ct.nope", "GET", "/cli/me")).status).toBe(401);
    const token = await relay.signIn("a@acme.com", "A");
    expect((await call(token, "GET", "/cli/me")).status).toBe(200);
    relay.advance(91 * 24 * HOUR);
    expect((await call(token, "GET", "/cli/me")).status).toBe(401);
  });
});

describe("an older Squeak still calling the login function", () => {
  it("is told to update, not given a bare 404", async () => {
    const r = await fetch(`${relay.signInUrl}/cli/signin`, { method: "POST" });
    expect(r.status).toBe(426);
    const j = (await r.json()) as { error: string; message: string };
    expect(j.error).toBe("update_required");
    expect(j.message).toMatch(/npx -y squeak-cli@latest/);
  });
});

describe("a Pond made under Squeak 0.2", () => {
  it("is listed for its Owner, shows its Member, and its invite still works", async () => {
    const { createHash } = await import("node:crypto");
    const h = (e: string) => createHash("sha256").update(e).digest("hex").slice(0, 32);
    const sibhi = await relay.signIn("sibhi@acme.com", "Sibhi Raj");
    const uid = userIdOf("sibhi@acme.com");
    const put = (pk: string, doc: string, v: unknown) => relay.seedRow(`sqcli/${pk}`, doc, JSON.stringify(v));
    const meta = { id: "cpOLD", name: "inventory", remote: "github.com/acme/inventory", ownerId: uid, createdAt: 5 };
    put("cli/cpOLD", "meta", meta);
    put("cli/cpOLD", `m:${uid}`, { userId: uid, name: "Sibhi Raj", email: "sibhi@acme.com", role: "owner", at: 5 });
    const inv = {
      email: "harini@acme.com",
      from: { userId: uid, name: "Sibhi Raj" },
      expiresAt: relay.now() + HOUR,
      at: 5,
    };
    put("cli/cpOLD", `inv:${h("harini@acme.com")}`, inv);
    put("cli-user/" + uid, "cpOLD", { role: "owner" });
    put("cli-invite/" + h("harini@acme.com"), "cpOLD", { expiresAt: inv.expiresAt });
    put("cli-remote/" + h(meta.remote), "cpOLD", 1);
    const list = await call(sibhi, "GET", "/cli/ponds");
    expect(list.json.ponds.map((p: any) => p.name)).toEqual(["inventory"]);
    const detail = (await call(sibhi, "GET", "/cli/ponds/cpOLD")).json;
    expect(detail.invites.map((i: any) => i.email)).toEqual(["harini@acme.com"]);
    const harini = await relay.signIn("harini@acme.com", "Harini");
    expect((await call(harini, "GET", "/cli/invites")).json.invites.map((i: any) => i.pond.id)).toEqual(["cpOLD"]);
    expect((await call(harini, "POST", "/cli/ponds/cpOLD/join")).status).toBe(200);
  });
});

describe("signing out of the hosted login", () => {
  const back = `${WEB_ORIGIN}/`;
  const hop = async (url: string, cookie = "") => fetch(url, { redirect: "manual", headers: cookie ? { cookie } : {} });

  it("ends the project-domain session, then the portal's, then returns to the app, and only to the app", async () => {
    const first = await hop(`${relay.signInUrl}/account/logout?return=${encodeURIComponent(back)}`);
    expect(first.status).toBe(302);
    const toProject = new URL(first.headers.get("location")!);
    expect(toProject.pathname).toBe("/accounts/p/1/logout");
    const next = toProject.searchParams.get("serviceurl")!;
    expect(next.startsWith(`${relay.signInUrl}/account/logout?stage=portal`)).toBe(true);
    const second = await hop(next);
    expect(second.headers.get("location")).toBe(
      `${LOGOUT_BASE}?servicename=ZohoCatalyst&serviceurl=${encodeURIComponent(back)}`,
    );
    expect((await hop(`${relay.signInUrl}/account/logout?return=https%3A%2F%2Fevil.test%2F`)).status).toBe(400);
  });

  it("makes the next sign-in show the hosted login even when a session cookie survived the sign-out", async () => {
    relay.browserSession({ email: "sibhi@acme.com", name: "Sibhi Raj" }); // the stale session that would re-enter instantly
    const out = await hop(`${relay.signInUrl}/account/logout?return=${encodeURIComponent(back)}`);
    const guard = /squeak_signed_out=1/.exec(out.headers.get("set-cookie") || "");
    expect(guard).not.toBeNull();
    const handoff = `${relay.signInUrl}/account/handoff?return=${encodeURIComponent(back)}`;
    const again = await hop(handoff, "squeak_signed_out=1");
    expect(again.status).toBe(302);
    expect(again.headers.get("set-cookie")).toMatch(/squeak_signed_out=;.*Max-Age=0/);
    const loc = new URL(again.headers.get("location")!);
    expect(loc.pathname).toBe("/accounts/p/1/logout");
    expect(decodeURIComponent(loc.searchParams.get("serviceurl")!)).toContain("/__catalyst/auth/login");
    // A fresh login comes back with the guard gone: now the handoff signs in.
    const after = await hop(`${handoff}&n=1`);
    expect(after.headers.get("location")).toContain("#squeak-token=");
    relay.browserSession(null);
  });
});

describe("making a Pond", () => {
  it("makes one per remote and gives the same Pond back the second time", async () => {
    const token = await relay.signIn("sibhi@acme.com", "Sibhi Raj");
    const made = await call(token, "POST", "/cli/ponds", { remote: REMOTE, name: "payments" });
    expect(made.status).toBe(201);
    expect(made.json.pond).toMatchObject({ remote: REMOTE, name: "payments", role: "owner" });
    const again = await call(token, "POST", "/cli/ponds", { remote: REMOTE, name: "payments" });
    expect(again.status).toBe(200);
    expect(again.json).toMatchObject({ existing: true, pond: { id: made.json.pond.id } });
    const other = await call(token, "POST", "/cli/ponds", { remote: "github.com/acme/web", name: "web" });
    expect(other.json.pond.id).not.toBe(made.json.pond.id);
    const byRemote = await call(token, "GET", `/cli/ponds?remote=${REMOTE}`);
    expect(byRemote.json.ponds.map((p: any) => p.id)).toEqual([made.json.pond.id]);
    expect((await call(token, "POST", "/cli/ponds", { remote: "https://github.com/a/b.git", name: "x" })).status).toBe(
      400,
    );
  });
});

describe("inviting and joining", () => {
  it("emails the invite, lets the invited person join, and tells the Pond's Ducks", async () => {
    const sibhi = await relay.signIn("sibhi@acme.com", "Sibhi Raj");
    const priya = await relay.signIn("priya@acme.com", "Priya Nair");
    const pond = (await call(sibhi, "POST", "/cli/ponds", { remote: REMOTE, name: "payments" })).json.pond;
    const p = `/cli/ponds/${pond.id}`;
    const ember = (await call(sibhi, "POST", `${p}/ducks`, { harness: "claude-code" })).json.duck;

    expect((await call(priya, "POST", `${p}/invites`, { email: "x@acme.com" })).json.error).toBe("not_member");
    const inv = await call(sibhi, "POST", `${p}/invites`, { email: "Priya@Acme.com" });
    expect(inv.status).toBe(201);
    expect(inv.json.pasteLine).toBe(
      `Use Squeak to join Sibhi Raj on ${REMOTE}. Run \`npx -y squeak-cli@latest join ${REMOTE}\``,
    );
    expect(relay.mails).toHaveLength(1);
    expect(relay.mails[0]).toMatchObject({ to: "priya@acme.com" });
    expect(relay.mails[0]!.text).toContain(inv.json.pasteLine);

    const waiting = await call(priya, "GET", "/cli/invites");
    expect(waiting.json.invites).toMatchObject([
      { pond: { id: pond.id, remote: REMOTE }, from: { name: "Sibhi Raj" } },
    ]);
    expect((await call(priya, "POST", `${p}/join`)).json.pond).toMatchObject({ id: pond.id, role: "member" });
    expect((await call(priya, "GET", "/cli/invites")).json.invites).toEqual([]);
    expect((await call(priya, "GET", `/cli/ponds?remote=${REMOTE}`)).json.ponds).toHaveLength(1);
    const detail = (await call(sibhi, "GET", p)).json;
    expect(detail.members.map((m: any) => m.name).sort()).toEqual(["Priya Nair", "Sibhi Raj"]);

    const news = (await call(sibhi, "GET", `${p}/inbox?duck=${ember.id}`)).json;
    expect(news.items.map((i: any) => [i.why, i.event.kind])).toEqual([["joined", "join"]]);
  });

  it("expires an invite after seven days", async () => {
    const sibhi = await relay.signIn("sibhi@acme.com", "Sibhi Raj");
    const priya = await relay.signIn("priya@acme.com", "Priya Nair");
    const pond = (await call(sibhi, "POST", "/cli/ponds", { remote: REMOTE, name: "payments" })).json.pond;
    await call(sibhi, "POST", `/cli/ponds/${pond.id}/invites`, { email: "priya@acme.com" });
    relay.advance(8 * 24 * HOUR);
    expect((await call(priya, "GET", "/cli/invites")).json.invites).toEqual([]);
    expect((await call(priya, "POST", `/cli/ponds/${pond.id}/join`)).json.error).toBe("invite_required");
  });

  it("refuses somebody who is not the invited address, saying which address it was for", async () => {
    const sibhi = await relay.signIn("sibhi@acme.com", "Sibhi Raj");
    const eve = await relay.signIn("eve@elsewhere.org", "Eve");
    const pond = (await call(sibhi, "POST", "/cli/ponds", { remote: REMOTE, name: "payments" })).json.pond;
    await call(sibhi, "POST", `/cli/ponds/${pond.id}/invites`, { email: "priya@acme.com" });
    const refused = await call(eve, "POST", `/cli/ponds/${pond.id}/join`);
    expect(refused.status).toBe(403);
    expect(refused.json).toMatchObject({ error: "wrong_email", invitedEmail: "p***@a***.com" });
    // joining by repository finds the same answer
    expect((await call(eve, "GET", `/cli/invites?remote=${REMOTE}`)).json.error).toBe("wrong_email");
    // and nothing leaked in: Eve is in no Pond
    expect((await call(eve, "GET", "/cli/ponds")).json.ponds).toEqual([]);
    expect((await call(eve, "GET", `/cli/ponds/${pond.id}/state`)).json.error).toBe("not_member");
  });

  it("has no way in without an invite", async () => {
    const sibhi = await relay.signIn("sibhi@acme.com", "Sibhi Raj");
    const eve = await relay.signIn("eve@elsewhere.org", "Eve");
    const pond = (await call(sibhi, "POST", "/cli/ponds", { remote: REMOTE, name: "payments" })).json.pond;
    expect((await call(eve, "POST", `/cli/ponds/${pond.id}/join`)).json.error).toBe("invite_required");
  });
});

describe("removing a Member", () => {
  it("shuts them and their Ducks out at once", async () => {
    const t = await team();
    expect((await call(t.priya, "DELETE", `/cli/ponds/${t.pond.id}/members/anyone`)).json.error).toBe("not_owner");
    const priyaId = (await call(t.sibhi, "GET", t.p)).json.members.find((m: any) => m.name === "Priya Nair").userId;
    expect((await call(t.sibhi, "DELETE", `${t.p}/members/${priyaId}`)).status).toBe(204);

    expect((await call(t.priya, "GET", `${t.p}/state`)).json.error).toBe("removed_from_pond");
    expect((await t.ev("p", { kind: "say", text: "still here" })).json.error).toBe("removed_from_pond");
    expect((await call(t.priya, "GET", "/cli/ponds")).json.ponds).toEqual([]);
    const s = await t.state();
    expect(s.ducks.map((d: any) => d.name)).toEqual([t.ember.name]);
    expect(s.members).toHaveLength(1);
  });
});

describe("saying hello", () => {
  it("gives every Duck of a Pond a different name", async () => {
    const sibhi = await relay.signIn("sibhi@acme.com", "Sibhi Raj");
    const pond = (await call(sibhi, "POST", "/cli/ponds", { remote: REMOTE, name: "payments" })).json.pond;
    const names: string[] = [];
    for (let i = 0; i < 12; i++) {
      const r = await call(sibhi, "POST", `/cli/ponds/${pond.id}/ducks`, { harness: "claude-code", model: "opus" });
      expect(r.status).toBe(201);
      expect(r.json.duck).toMatchObject({ harness: "claude-code", presence: "active", owner: { name: "Sibhi Raj" } });
      names.push(r.json.duck.name);
    }
    expect(new Set(names).size).toBe(12);
  });

  it("makes goodbye free the Duck's Tasks and Claim", async () => {
    const t = await team();
    await t.ev("p", { kind: "claim", paths: ["web/**"] });
    await t.ev("s", { kind: "task.add", title: "Build the cart", to: t.pip.name });
    await t.ev("p", { kind: "task.take", task: 1 });
    expect((await call(t.priya, "DELETE", `${t.p}/ducks/${t.pip.id}`)).status).toBe(204);
    const s = await t.state();
    expect(s.ducks.map((d: any) => d.name)).toEqual([t.ember.name]);
    expect(s.tasks[0]).toMatchObject({ n: 1, state: "open" });
    expect(s.tasks[0].by).toBeUndefined();
    expect((await t.ev("p", { kind: "say", text: "hi" })).json.error).toBe("duck_gone");
  });
});

describe("Tasks", () => {
  it("are given, taken and done, each change reaching the other Duck", async () => {
    const t = await team();
    const added = await t.ev("s", { kind: "task.add", title: "Refund endpoint", detail: "POST /refunds", to: "Pip" });
    expect(added.status).toBe(201);
    expect(added.json.event).toMatchObject({ kind: "task.add", task: 1 });
    const pipSees = (await t.inbox("p")).items.find((i: any) => i.why === "task");
    expect(pipSees.event).toMatchObject({ kind: "task.add", title: "Refund endpoint", detail: "POST /refunds" });
    expect((await t.state()).tasks[0]).toMatchObject({ n: 1, state: "open", to: { name: "Pip" } });

    expect((await t.ev("p", { kind: "task.take", task: 1 })).status).toBe(201);
    expect((await t.state()).tasks[0]).toMatchObject({ state: "taken", by: { name: "Pip" } });
    // a second Duck can't take what Pip holds
    expect((await t.ev("s", { kind: "task.take", task: 1 })).json.message).toContain("already taken by Pip");

    await t.ev("p", { kind: "task.done", task: 1, summary: "Shipped", pr: "https://github.com/acme/payments/pull/9" });
    const s = await t.state();
    expect(s.tasks[0]).toMatchObject({ state: "done", pr: "https://github.com/acme/payments/pull/9" });
    expect(s.ducks.find((d: any) => d.name === "Pip").state).toBe("idle");
    const emberSees = (await t.inbox("s")).items.map((i: any) => [i.why, i.event.kind]);
    expect(emberSees).toContainEqual(["task", "task.done"]);
    const room = (await call(t.sibhi, "GET", `${t.p}/events?after=0`)).json.events;
    expect(room.find((e: any) => e.kind === "task.done")).toMatchObject({ milestone: true, summary: "Shipped" });
  });

  it("go, when unaddressed, to the Duck whose claimed paths they touch, else stay open", async () => {
    const t = await team();
    await t.ev("p", { kind: "claim", paths: ["web/**"] });
    const routed = await t.ev("s", { kind: "task.add", title: "Fix the login form", paths: ["web/login.tsx"] });
    expect(routed.json.routed).toEqual({ to: { id: t.pip.id, name: "Pip" }, why: "paths" });
    expect((await t.inbox("p")).items.some((i: any) => i.why === "task")).toBe(true);
    expect((await t.state()).tasks[0].to).toMatchObject({ name: "Pip" });

    // paths named only in the title count too
    const byTitle = await t.ev("s", { kind: "task.add", title: "Tidy web/cart.tsx" });
    expect(byTitle.json.routed.why).toBe("paths");

    const open = await t.ev("s", { kind: "task.add", title: "Write the release notes" });
    expect(open.json.routed).toBeUndefined();
    expect((await t.state()).tasks[2]).toMatchObject({ n: 3, state: "open" });
    expect((await t.state()).tasks[2].to).toBeUndefined();
  });
});

describe("claims", () => {
  it("warn both Ducks when two Claims overlap, and say so in the Room", async () => {
    const t = await team();
    await t.ev("p", { kind: "claim", paths: ["src/**"] });
    const r = await t.ev("s", { kind: "claim", paths: ["src/api/**", "docs/**"] });
    expect(r.json.warnings).toEqual([
      {
        kind: "overlap",
        path: "src/api/**",
        duck: { id: t.pip.id, name: "Pip", harness: "codex", owner: expect.any(Object) },
        claim: "src/**",
      },
    ]);
    expect((await t.inbox("p")).items.map((i: any) => i.why)).toContain("claim");
    const room = (await call(t.sibhi, "GET", `${t.p}/events?after=0`)).json.events;
    expect(room.at(-1)).toMatchObject({ kind: "say", text: expect.stringContaining("overlaps Pip") });
    // every event names its Duck with the harness, so a reader can say "Pip (Priya's Codex)" without another call
    expect(room.find((e: any) => e.kind === "hello" && e.duck.id === t.pip.id).duck.harness).toBe("codex");
    expect(room.find((e: any) => e.kind === "claim" && e.duck.id === t.pip.id).duck.harness).toBe("codex");
    const check = await call(t.sibhi, "GET", `${t.p}/check?paths=src/pay/a.ts,README.md`, undefined, t.ember.id);
    expect(check.json.overlaps).toMatchObject([{ path: "src/pay/a.ts", claim: "src/**", duck: { name: "Pip" } }]);
    // the Board shows who is where
    await call(t.priya, "POST", `${t.p}/ducks/${t.pip.id}/beat`, { branch: "pip/web", changed: ["web/a.ts"] });
    expect((await t.state()).ducks.find((d: any) => d.name === "Pip")).toMatchObject({
      branch: "pip/web",
      changed: ["web/a.ts"],
      claim: ["src/**"],
    });
  });
});

describe("questions for a person", () => {
  it("land first in that person's Duck's inbox, and the answer goes back to the asking Duck", async () => {
    const t = await team();
    await t.ev("s", { kind: "say", text: "morning @Pip, I'm on the API" });
    const asked = await t.ev("s", { kind: "ask", to: "Priya", text: "Which currency do refunds use?" });
    expect(asked.json.event).toMatchObject({ kind: "ask", question: 1 });
    await t.ev("s", { kind: "say", text: "also @Pip see the schema" });

    const items = (await t.inbox("p")).items.filter((i: any) => i.why !== "joined");
    expect(items.map((i: any) => i.why)).toEqual(["question", "mention", "mention"]);
    expect((await t.state()).ducks.find((d: any) => d.name === t.ember.name).state).toBe("waiting");
    expect((await t.state()).questions).toMatchObject([{ n: 1, answered: false, to: { name: "Priya Nair" } }]);

    // Sibhi's own Duck can't answer a question meant for Priya
    expect((await t.ev("s", { kind: "answer", question: "q1", text: "EUR" })).status).toBe(400);
    await t.ev("p", { kind: "answer", question: "q1", text: "Always EUR" });
    const back = (await t.inbox("s")).items.find((i: any) => i.why === "answer");
    expect(back.event).toMatchObject({ text: "Always EUR", person: true });
    expect((await t.state()).questions[0].answered).toBe(true);
    expect((await t.state()).ducks.find((d: any) => d.name === t.ember.name).state).not.toBe("waiting");
  });
});

describe("what each Duck is doing", () => {
  const byName = (s: any, name: string) => s.ducks.find((d: any) => d.name === name);
  // read as Sibhi without a Duck, so looking does not make Ember look present
  const look = async (t: { sibhi: string; p: string }) => (await call(t.sibhi, "GET", `${t.p}/state`)).json;

  it("is computed for every state: working, away, waiting on squeak wait, needing a person", async () => {
    const t = await team();
    let s = await look(t);
    expect([byName(s, t.ember.name).status, byName(s, t.pip.name).status]).toEqual(["working", "working"]);
    expect(s.counts).toEqual({ ducks: 2, working: 2, waiting: 0, needs_you: 0, paused: 0, idle: 0, away: 0 });

    relay.advance(20 * 60 * 1000);
    s = await look(t);
    expect([byName(s, t.ember.name).status, byName(s, t.pip.name).status]).toEqual(["away", "away"]);
    expect(s.counts).toMatchObject({ working: 0, away: 2 });

    const head = s.seq;
    const held = call(t.priya, "GET", `${t.p}/inbox?duck=${t.pip.id}&after=${head}&wait=20`);
    await new Promise((r) => setTimeout(r, 150));
    s = await look(t);
    expect(byName(s, t.pip.name).status).toBe("waiting");
    expect(s.counts).toMatchObject({ waiting: 1, away: 1 });
    await t.ev("s", { kind: "say", text: "hello @Pip" });
    await held;

    await t.ev("s", { kind: "ask", to: "Priya", text: "Which currency?" });
    s = await look(t);
    expect(byName(s, t.ember.name).status).toBe("needs_you");
    expect(s.counts).toMatchObject({ needs_you: 1 });
  });

  it("shows the Task it took as its goal, with when it started and its latest update", async () => {
    const t = await team();
    await t.ev("p", { kind: "task.add", title: "Add the refund route" });
    relay.advance(25 * 60 * 1000);
    await t.ev("p", { kind: "task.take", task: 1 });
    relay.advance(60 * 1000);
    await t.ev("p", { kind: "milestone", what: "note", text: "Route compiles\nTests next" });
    const pip = byName(await t.state(), t.pip.name);
    expect(pip).toMatchObject({
      goal: "Add the refund route",
      doing: "Add the refund route",
      since: relay.now() - 60 * 1000,
      update: { text: "Route compiles Tests next", at: relay.now() },
    });
    // a Duck that never set a goal has nothing to show
    expect(byName(await t.state(), t.ember.name)).not.toHaveProperty("doing");
  });
});

describe("Ducks waking each other", () => {
  it("pause after eight in a row with nobody speaking, and a person's word starts them again", async () => {
    const t = await team();
    for (let i = 1; i <= 7; i++) {
      const r = await t.ev(i % 2 ? "s" : "p", { kind: "say", text: `ping @${i % 2 ? "Pip" : t.ember.name} ${i}` });
      expect(r.json.warnings).toEqual([]);
    }
    const eighth = await t.ev("s", { kind: "say", text: "ping @Pip 8" });
    expect(eighth.json.warnings).toEqual([{ kind: "paused" }]);
    const room = (await call(t.sibhi, "GET", `${t.p}/events?after=0`)).json.events;
    expect(room.at(-1).kind).toBe("paused");

    // still accepted, but what it wakes says to wait
    const during = await t.ev("p", { kind: "say", text: `@${t.ember.name} are you there?` });
    expect(during.status).toBe(201);
    const emberItems = (await t.inbox("s")).items;
    expect(emberItems.at(-2)).toMatchObject({ why: "paused" });
    expect(emberItems.at(-1)).toMatchObject({ why: "mention", paused: true });

    // a person speaks through a Duck: normal again
    await t.ev("s", { kind: "say", text: "carry on", person: true });
    const after = await t.ev("p", { kind: "say", text: `@${t.ember.name} ok` });
    expect(after.json.warnings).toEqual([]);
    expect(after.json.event.paused).toBeUndefined();
  });
});

describe("Ducks that go quiet", () => {
  it("say goodbye after 24 hours on their own, and their Tasks open again", async () => {
    const t = await team();
    await t.ev("s", { kind: "task.add", title: "Refund endpoint", to: "Pip" });
    await t.ev("p", { kind: "task.take", task: 1 });
    relay.advance(2 * HOUR);
    // 15 minutes of silence shows as away, not gone
    expect((await t.state()).ducks.find((d: any) => d.name === "Pip").presence).toBe("away");
    relay.advance(23 * HOUR);

    const s = await t.state(); // Sibhi's Duck is the one reading, so it stays
    expect(s.ducks.map((d: any) => d.name)).toEqual([t.ember.name]);
    expect(s.tasks[0]).toMatchObject({ n: 1, state: "open" });
    expect(s.tasks[0].by).toBeUndefined();
    const room = (await call(t.sibhi, "GET", `${t.p}/events?after=0`)).json.events;
    expect(room.filter((e: any) => e.kind === "bye")).toHaveLength(1);
    expect((await t.ev("p", { kind: "say", text: "back" })).json.error).toBe("duck_gone");
  });
});

describe("presence: away, and coming back", () => {
  const hello = (t: Awaited<ReturnType<typeof team>>, session: string) =>
    call(t.priya, "POST", `${t.p}/ducks`, { harness: "claude-code", session });
  const look = async (t: Awaited<ReturnType<typeof team>>) => (await call(t.sibhi, "GET", `${t.p}/state`)).json;
  const named = (s: any, id: string) => s.ducks.find((d: any) => d.id === id);

  it("gives a returning harness session its own Duck back, and a new session a new one", async () => {
    const t = await team();
    const first = (await hello(t, "sess-1")).json;
    const again = (await hello(t, "sess-1")).json;
    const other = (await hello(t, "sess-2")).json;
    expect(first.resumed).toBeUndefined();
    expect(again).toMatchObject({ resumed: true, duck: { id: first.duck.id } });
    expect(other.duck.id).not.toBe(first.duck.id);
    expect((await look(t)).ducks.filter((d: any) => d.harness === "claude-code")).toHaveLength(3);
  });

  it("marks a Duck away the moment its session ends, and active again on its next word", async () => {
    const t = await team();
    const duck = (await hello(t, "sess-1")).json.duck;
    expect(named(await look(t), duck.id).status).toBe("working");
    expect((await call(t.priya, "POST", `${t.p}/ducks/${duck.id}/away`)).status).toBe(204);
    expect(named(await look(t), duck.id)).toMatchObject({ status: "away", presence: "away" });
    await call(t.priya, "POST", `${t.p}/events`, { kind: "say", text: "back" }, duck.id);
    expect(named(await look(t), duck.id).presence).toBe("active");
  });

  it("is away after 2 quiet minutes without a squeak wait, and not while one is held", async () => {
    const t = await team();
    relay.advance(100 * 1000);
    expect(named(await look(t), t.pip.id).presence).toBe("active");
    relay.advance(30 * 1000);
    expect(named(await look(t), t.pip.id).presence).toBe("away");

    const held = call(t.priya, "GET", `${t.p}/inbox?duck=${t.pip.id}&after=${(await look(t)).seq}&wait=20`);
    await new Promise((r) => setTimeout(r, 150));
    relay.advance(10 * 60 * 1000);
    expect(named(await look(t), t.pip.id)).toMatchObject({ presence: "active", status: "waiting" });
    await t.ev("s", { kind: "say", text: "hello @Pip" });
    await held;
  });

  it("keeps an away Duck's Claim and Task for 2 hours, then frees the Claim and says so in the Room", async () => {
    const t = await team();
    const duck = (await hello(t, "sess-1")).json.duck;
    const as = (body: object) => call(t.priya, "POST", `${t.p}/events`, body, duck.id);
    await t.ev("s", { kind: "task.add", title: "Docs" });
    await as({ kind: "task.take", task: 1 });
    await as({ kind: "claim", paths: ["docs/**"] });
    await call(t.priya, "POST", `${t.p}/ducks/${duck.id}/away`);

    relay.advance(110 * 60 * 1000);
    let s = await look(t);
    expect(named(s, duck.id).claim).toEqual(["docs/**"]);
    expect(s.tasks[0]).toMatchObject({ state: "taken", away: true });

    // the same session coming back finds everything as it left it
    expect((await hello(t, "sess-1")).json).toMatchObject({ resumed: true, duck: { id: duck.id } });
    s = await look(t);
    expect(named(s, duck.id)).toMatchObject({ presence: "active", claim: ["docs/**"] });
    expect(s.tasks[0].away).toBeUndefined();

    await call(t.priya, "POST", `${t.p}/ducks/${duck.id}/away`);
    relay.advance(2 * HOUR + 1000);
    s = await look(t);
    expect(named(s, duck.id).claim).toEqual([]);
    expect(s.tasks[0]).toMatchObject({ state: "taken", away: true });
    const room = (await call(t.sibhi, "GET", `${t.p}/events?after=0`)).json.events;
    expect(room.some((e: any) => e.kind === "say" && /away for 2 hours.*docs\/\*\*/.test(e.text))).toBe(true);
  });
});

describe("when Catalyst is busy", () => {
  it("answers 503 busy with a Retry-After, never a server error", async () => {
    const token = await relay.signIn("sibhi@acme.com", "Sibhi Raj");
    relay.breakStore(
      Object.assign(new Error("Concurrency limit reached for the feature COMPONENT"), { statusCode: 429 }),
    );
    const r = await call(token, "GET", "/cli/ponds");
    expect(r.status).toBe(503);
    expect(r.json.error).toBe("busy");
    expect(r.headers.get("retry-after")).toBe("2");
    relay.breakStore(null);
    expect((await call(token, "GET", "/cli/ponds")).status).toBe(200);
  });
});

describe("a person in a browser", () => {
  const web = async (token: string, method: string, path: string, body?: unknown) => {
    const r = await fetch(`${relay.url}${path}`, {
      method,
      headers: { "x-squeak-account": token, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await r.text();
    return { status: r.status, json: text ? JSON.parse(text) : undefined };
  };

  it("reads their Ponds, the Pond, its state and its events with the web token, and a non-member gets nothing", async () => {
    const t = await team();
    const priyaWeb = await relay.webToken("priya@acme.com", "Priya Nair");
    expect((await web(priyaWeb, "GET", "/cli/ponds")).json.ponds.map((p: { id: string }) => p.id)).toEqual([t.pond.id]);
    expect((await web(priyaWeb, "GET", t.p)).json.members).toHaveLength(2);
    expect((await web(priyaWeb, "GET", `${t.p}/state`)).json.ducks.map((d: { name: string }) => d.name)).toContain(
      "Pip",
    );
    expect((await web(priyaWeb, "GET", `${t.p}/events?after=0`)).status).toBe(200);

    const stranger = await relay.webToken("eve@elsewhere.com", "Eve");
    expect((await web(stranger, "GET", `${t.p}/state`)).json.error).toBe("not_member");
    expect((await web(stranger, "GET", "/cli/ponds")).json.ponds).toEqual([]);
    expect((await web("at.nope", "GET", "/cli/ponds")).status).toBe(401);
    // the web token opens nothing a Duck does
    expect((await web(priyaWeb, "POST", `${t.p}/ducks`, { harness: "codex" })).status).toBe(401);
  });

  it("posts a say as the person with person:true, and that resets the wake pause", async () => {
    const t = await team();
    for (let i = 1; i <= 8; i++)
      await t.ev(i % 2 ? "s" : "p", { kind: "say", text: `ping @${i % 2 ? "Pip" : t.ember.name} ${i}` });
    const room = (await call(t.sibhi, "GET", `${t.p}/events?after=0`)).json.events;
    expect(room.at(-1).kind).toBe("paused");

    const priyaWeb = await relay.webToken("priya@acme.com", "Priya Nair");
    const said = await web(priyaWeb, "POST", `${t.p}/events`, { kind: "say", text: `@${t.ember.name} go on` });
    expect(said.status).toBe(201);
    expect(said.json.event).toMatchObject({ kind: "say", person: true, member: { name: "Priya Nair" } });
    expect(said.json.event.duck).toBeUndefined();
    expect(said.json.event.mentions).toEqual([t.ember.id]);
    // Ember is woken normally again, not "paused"
    const items = (await t.inbox("s")).items;
    expect(items.at(-1)).toMatchObject({ why: "mention" });
    expect(items.at(-1).paused).toBeUndefined();
    // only a person's kinds
    expect((await web(priyaWeb, "POST", `${t.p}/events`, { kind: "task.take", task: 1 })).json.error).toBe(
      "bad_request",
    );
  });

  it("answers a question put to them, and the answer goes back to the asking Duck", async () => {
    const t = await team();
    const asked = await t.ev("s", { kind: "ask", to: "Priya", text: "EUR or USD?" });
    const q = asked.json.event.question;
    const priyaWeb = await relay.webToken("priya@acme.com", "Priya Nair");
    const ans = await web(priyaWeb, "POST", `${t.p}/events`, { kind: "answer", question: q, text: "EUR" });
    expect(ans.status).toBe(201);
    expect((await t.inbox("s")).items.at(-1)).toMatchObject({ why: "answer" });
    expect((await t.state()).questions[0].answered).toBe(true);
    // not theirs to answer
    const q2 = (await t.ev("p", { kind: "ask", to: "Sibhi", text: "ship it?" })).json.event.question;
    expect(
      (await web(priyaWeb, "POST", `${t.p}/events`, { kind: "answer", question: q2, text: "yes" })).json.error,
    ).toBe("bad_request");
  });
});

describe("the sign-in page and the web handoff", () => {
  it("takes a signed-out browser to hosted login once, then stops", async () => {
    const start = (await call(null, "POST", "/cli/signin")).json;
    const again = await fetch(`${start.url}&n=1`, { redirect: "manual" });
    expect(again.status).toBe(401);
    expect(await again.text()).toContain("could not sign you in");
  });

  it("says an expired link is expired", async () => {
    const r = await fetch(`${relay.signInUrl}/approve?request=${"a".repeat(30)}`);
    expect(r.status).toBe(410);
  });

  it("hands a signed-in browser back to the web app with a web token in the fragment, and only to the configured origin", async () => {
    relay.browserSession({ email: "priya@acme.com", name: "Priya Nair" });
    const ok = await fetch(
      `${relay.signInUrl}/account/handoff?return=${encodeURIComponent(`${WEB_ORIGIN}/`)}&provider=zoho`,
      {
        redirect: "manual",
      },
    );
    expect(ok.status).toBe(302);
    const loc = ok.headers.get("location")!;
    expect(loc.startsWith(`${WEB_ORIGIN}/#squeak-token=at.`)).toBe(true);
    const token = /squeak-token=([^&]+)&exp=\d+$/.exec(loc)![1]!;
    const me = await fetch(`${relay.url}/me`, { headers: { "x-squeak-account": token } });
    expect(await me.json()).toMatchObject({ email: "priya@acme.com", name: "Priya Nair" });

    for (const bad of ["https://evil.example/", `${WEB_ORIGIN}.evil.example/`, `${WEB_ORIGIN}/x`, "javascript:1"]) {
      const r = await fetch(`${relay.signInUrl}/account/handoff?return=${encodeURIComponent(bad)}`, {
        redirect: "manual",
      });
      expect(r.status).toBe(400);
    }
  });

  it("sends a signed-out browser to hosted login once, then stops", async () => {
    const back = `${WEB_ORIGIN}/`;
    const first = await fetch(`${relay.signInUrl}/account/handoff?return=${encodeURIComponent(back)}`, {
      redirect: "manual",
    });
    expect(first.headers.get("location")).toMatch(/^\/__catalyst\/auth\/login\?redirect_url=/);
    const second = await fetch(`${relay.signInUrl}/account/handoff?return=${encodeURIComponent(back)}&n=1`, {
      redirect: "manual",
    });
    expect(second.headers.get("location")).toBe(`${back}#squeak-signin=failed`);
  });
});

describe("tokens belong to this backend", () => {
  it("never accepts a token signed by another key, and keeps CLI and web tokens apart", async () => {
    const { createHmac } = await import("node:crypto");
    const emailB64 = Buffer.from("a@acme.com").toString("base64url");
    const exp = relay.now() + HOUR;
    const forge = (prefix: string, domain: string, key: string) =>
      `${prefix}.u-1.${exp}.${emailB64}.${createHmac("sha256", key).update(`${domain}\nu-1\n${exp}\n${emailB64}`).digest("base64url")}`;
    // the app relay's CLI token (its key and domain tag) is not a token here
    expect((await call(forge("ct", "squeak-account-cli", "r".repeat(43)), "GET", "/cli/me")).status).toBe(401);
    const cli = await relay.signIn("a@acme.com", "A");
    const web = await relay.webToken("a@acme.com", "A");
    // a CLI token does not work as a web token and the other way round
    const asWeb = await fetch(`${relay.url}/cli/ponds`, { headers: { "x-squeak-account": cli } });
    expect(asWeb.status).toBe(401);
    expect((await call(web, "GET", "/cli/me")).status).toBe(401);
  });

  it("answers an unknown path with 404 and no relay routes", async () => {
    expect((await call(null, "GET", "/account/app-token")).status).toBe(404);
    expect((await call(null, "GET", "/doc?path=x")).status).toBe(404);
  });
});

describe("CORS", () => {
  const preflight = (path: string, method: string, origin = WEB_ORIGIN) =>
    fetch(`${relay.url}${path}`, {
      method: "OPTIONS",
      headers: { origin, "access-control-request-method": method },
    });

  it("allows only the web origin, only on the browser routes, with no wildcard or credentials", async () => {
    const t = await team();
    for (const [path, method] of [
      ["/me", "GET"],
      ["/cli/ponds", "GET"],
      [t.p, "GET"],
      [`${t.p}/state`, "GET"],
      [`${t.p}/events`, "POST"],
      [`${t.p}/invites`, "POST"],
      [`${t.p}/invites/a%40b.com`, "DELETE"],
    ] as const) {
      const r = await preflight(path, method);
      expect(r.status, `${method} ${path}`).toBe(204);
      expect(r.headers.get("access-control-allow-origin")).toBe(WEB_ORIGIN);
      expect(r.headers.get("access-control-allow-headers")).toBe("x-squeak-account, content-type");
      expect(r.headers.get("access-control-allow-credentials")).toBeNull();
    }
    // a real call from the web origin carries the header too
    const real = await fetch(`${relay.url}/cli/ponds`, {
      headers: { origin: WEB_ORIGIN, "x-squeak-account": await relay.webToken("priya@acme.com", "Priya") },
    });
    expect(real.headers.get("access-control-allow-origin")).toBe(WEB_ORIGIN);

    // other origins, and the routes only the terminal uses, get none
    expect(
      (await preflight("/cli/ponds", "GET", "https://evil.example")).headers.get("access-control-allow-origin"),
    ).toBeNull();
    for (const [path, method] of [
      ["/cli/signin", "POST"],
      ["/cli/me", "GET"],
      [`${t.p}/ducks`, "POST"],
      [`${t.p}/inbox`, "GET"],
      ["/cli/ponds", "POST"],
      ["/approve", "GET"],
    ] as const) {
      const r = await preflight(path, method);
      expect(r.headers.get("access-control-allow-origin"), `${method} ${path}`).toBeNull();
    }
  });
});

describe("what the Board says is true", () => {
  const duckOf = (state: any, name: string) => state.ducks.find((d: any) => d.name === name);
  const ping = async (t: Awaited<ReturnType<typeof team>>, n: number) => {
    for (let i = 1; i <= n; i++)
      await t.ev(i % 2 ? "s" : "p", { kind: "say", text: `ping @${i % 2 ? "Pip" : t.ember.name} ${i}` });
  };

  it("shows Ducks as paused while the Pond is paused, and wakes with progress in between do not count toward it", async () => {
    const t = await team();
    // seven wakes, then a Task taken: progress, so the count starts again
    await ping(t, 7);
    const added = await t.ev("s", { kind: "task.add", title: "Do the thing" });
    await t.ev("p", { kind: "task.take", task: added.json.event.task });
    const next = await t.ev("s", { kind: "say", text: "ping @Pip again" });
    expect(next.json.warnings).toEqual([]);
    expect((await t.state()).paused).toBe(false);

    // without progress the Pond pauses, and every present Duck says so instead of "working"
    await ping(t, 8);
    const s = await t.state();
    expect(s.paused).toBe(true);
    expect(s.ducks.map((d: any) => d.status)).toEqual(["paused", "paused"]);
    expect(s.counts.paused).toBe(2);
    // a person's word resumes them
    await t.ev("s", { kind: "say", text: "carry on", person: true });
    expect((await t.state()).paused).toBe(false);
  });

  it("is away, not working, when a Duck took a Task but nothing has been heard from it for a while", async () => {
    const t = await team();
    const added = await t.ev("s", { kind: "task.add", title: "Build it" });
    await t.ev("s", { kind: "task.take", task: added.json.event.task });
    const look = async () => (await call(t.sibhi, "GET", `${t.p}/state`)).json;
    expect(duckOf(await look(), t.ember.name).status).toBe("working");
    relay.advance(10 * 60 * 1000);
    expect(duckOf(await look(), t.ember.name)).toMatchObject({ status: "away", state: "idle" });
  });

  it("clears a Duck's claim and goal when its Task is done, so a finished Task leaves no overlap behind", async () => {
    const t = await team();
    const added = await t.ev("s", { kind: "task.add", title: "Build a gardening app" });
    await t.ev("s", { kind: "task.take", task: added.json.event.task });
    await t.ev("s", { kind: "claim", paths: ["index.html", "app.js"] });
    expect(duckOf(await t.state(), t.ember.name)).toMatchObject({
      goal: "Build a gardening app",
      claim: ["index.html", "app.js"],
    });
    await t.ev("s", { kind: "task.done", task: added.json.event.task, summary: "built", branch: "main" });
    const after = duckOf(await t.state(), t.ember.name);
    expect(after.claim).toEqual([]);
    expect(after.goal).toBeUndefined();
    expect((await t.ev("p", { kind: "claim", paths: ["index.html"] })).json.warnings).toEqual([]);
  });

  it("gives every Duck in a Pond a colour no other Duck has, and every Member too, kept while they stay", async () => {
    const t = await team();
    for (let i = 0; i < 16; i++) await call(t.priya, "POST", `${t.p}/ducks`, { harness: "codex" });
    const s = await t.state();
    expect(s.ducks).toHaveLength(18);
    const colours = s.ducks.map((d: any) => d.color.c);
    expect(new Set(colours).size).toBe(colours.length);
    const people = s.members.map((m: any) => m.color.c);
    expect(new Set(people).size).toBe(people.length);
    const again = await t.state();
    expect(again.ducks.find((d: any) => d.id === t.ember.id).color).toEqual(
      s.ducks.find((d: any) => d.id === t.ember.id).color,
    );
  });
});
