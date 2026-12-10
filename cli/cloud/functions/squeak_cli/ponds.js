// Squeak CLI Ponds (the CLI backend, cli/cloud) (cli/docs/api.md, "Ponds", "Invites and membership", "Ducks", "Events", "Reading"): the store side. A CLI Pond
// lives in the relay's own NoSQL partitions, never in the people tables (those need Data Store set-up), and its history is one
// append-only log in the existing change feed (feed.js), so seq is the Pond's, gapless and unique.
//
// Partitions (relay-owned: no /doc or /list path can name them):
//   cli/<pondId>        docs: meta, m:<userId> (a Member), inv:<emailHash> (a pending invite), seen:<duckId> (last seen, branch,
//                       changed files), bye:<duckId> (one-shot marker of an automatic goodbye), snap (the folded state, a cache)
//   cli-user/<userId>   docs: <pondId> -> {role}: the Ponds an account is in
//   cli-invite/<hash>   docs: <pondId> -> {expiresAt}: the invites waiting for an email address
//   cli-remote/<hash>   docs: <pondId>: the Ponds of one repository remote
//   feed/<pondId>       the event log; feed/<pondId>-tasks and feed/<pondId>-q are gapless counters for #n and q<n>
//
// What is derived (Tasks, the Board, questions, Duck presence) is a fold of the log (cli-events.js); a snapshot of the fold is
// kept only to skip re-reading old events, and is safe to lose or to write twice.
const crypto = require("node:crypto");
const {
  CliError,
  plan,
  apply,
  reachesCap,
  emptyState,
  pickName,
  globsOverlap,
  duckRef,
  isActive,
  lastSeenOf,
} = require("./events");
const ev = require("./events");
const { normEmail, EMAIL_STRICT } = require("./ids");
const { maskEmail, buildInviteMail } = require("./mail");

const DAY_MS = 24 * 60 * 60 * 1000;
const INVITE_TTL_MS = 7 * DAY_MS;
const MAX_PONDS_PER_USER = 100;
const MAX_INVITES = 50;
const MAX_MEMBERS = 50;
const SNAP_EVERY = 25;
const TOUCH_EVERY_MS = 20 * 1000;
const PAGE = 100;

const hash = (s) => crypto.createHash("sha256").update(String(s)).digest("hex").slice(0, 32);
const pk = (pondId) => `cli/${pondId}`;
const remoteOk = (r) =>
  typeof r === "string" &&
  r.length <= 200 &&
  /^[a-z0-9][a-z0-9.-]*(:\d{1,5})?(\/[a-z0-9._~-]+)+$/.test(r) &&
  !r.endsWith(".git") &&
  !r.includes("//");
const parse = (json) => {
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
};
const err = (status, code, message, extra) => new CliError(status, code, message, extra);
const notFound = (what = "pond") => err(404, "not_found", `There is no such ${what}.`);
const notMember = () => err(403, "not_member", "You are not in this Pond.");
const notOwner = () => err(403, "not_owner", "Only the Pond's Owner can do that.");
const duckGone = () => err(410, "duck_gone", "That Duck has said goodbye. Say hello again to carry on.");

/** A GitHub username: letters, digits and hyphens, at most 39. Anything else is not one. */
const githubLoginOf = (v) =>
  typeof v === "string" && /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(v.trim()) ? v.trim() : "";

function createCliPonds({ store, feed, now, mail, log = () => {}, random = Math.random }) {
  const clock = () => (now ? now() : Date.now());
  const newPondId = () => `cp${crypto.randomBytes(18).toString("base64url")}`;
  const newDuckId = () => `dk${crypto.randomBytes(6).toString("hex")}`;

  // ---- reading a Pond's rows and log ------------------------------------------------------------------------------

  /** Everything kept beside the log, in one list call. */
  async function loadRows(pondId) {
    const rows = await store.list(pk(pondId));
    const out = { meta: null, members: {}, invites: {}, seen: {}, snap: null };
    for (const r of rows) {
      const v = parse(r.json);
      if (!v) continue;
      if (r.doc === "meta") out.meta = v;
      else if (r.doc === "snap") out.snap = v;
      else if (r.doc.startsWith("m:")) out.members[r.doc.slice(2)] = v;
      else if (r.doc.startsWith("inv:")) out.invites[r.doc.slice(4)] = v;
      else if (r.doc.startsWith("seen:")) out.seen[r.doc.slice(5)] = v;
    }
    return out;
  }

  /** The Pond's events after `after`, oldest first, up to `limit`, as stored plus their seq. */
  async function readEvents(pondId, after, limit) {
    const out = [];
    let since = after;
    while (out.length < limit) {
      const page = await feed.changes(pondId, since, Math.min(PAGE, limit - out.length));
      for (const c of page.changes) if (c.doc) out.push({ ...c.doc, seq: c.seq });
      if (!page.more || !page.changes.length) break;
      since = page.next;
    }
    return out;
  }

  async function foldState(pondId, rows) {
    if (!feed.enabled) throw Object.assign(new Error("store keeps no feed"), { status: 500 });
    const state = rows.snap && typeof rows.snap.seq === "number" ? rows.snap : emptyState();
    const events = await readEvents(pondId, state.seq, Infinity);
    for (const e of events) apply(state, e);
    if (events.length >= SNAP_EVERY) await store.put(pk(pondId), "snap", JSON.stringify(state)).catch(() => undefined);
    return state;
  }

  /** Appends one event and folds it into the in-memory state; returns the stored event with its seq. */
  async function write(pondId, state, doc) {
    const seq = await feed.append(pondId, { kind: "cli", id: "e", doc });
    const stored = { ...doc, seq };
    const prev = state.seq;
    apply(state, stored);
    state.seq = Math.max(prev, seq);
    return stored;
  }

  async function touch(pondId, rows, duckId, extra) {
    const prev = rows.seen[duckId];
    const t = clock();
    if (!extra && prev && t - prev.at < TOUCH_EVERY_MS) return;
    const doc = { ...(prev || {}), ...(extra || {}), at: t };
    rows.seen[duckId] = doc;
    await store.put(pk(pondId), `seen:${duckId}`, JSON.stringify(doc));
  }

  async function sayBye(pondId, state, duck, reason) {
    return write(pondId, state, {
      at: clock(),
      kind: "bye",
      duck: duckRef(duck),
      person: false,
      reason,
      wakes: false,
      inbox: [],
    });
  }

  /** A Duck unseen for 24 hours says goodbye when anyone next reads the Pond: its Tasks reopen, its Claim goes. */
  async function sweep(pondId, state, rows) {
    const t = clock();
    for (const d of Object.values(state.ducks)) {
      if (t - lastSeenOf(d, rows.seen) < ev.GOODBYE_MS) continue;
      if (!(await store.claim(pk(pondId), `bye:${d.id}`, "1"))) continue;
      await sayBye(pondId, state, d, "unseen");
    }
  }

  /**
   * The signed-in person's view of a Pond: its rows, their Membership and the folded state, with the acting Duck (the
   * x-squeak-duck header, or the inbox's ?duck=) counted as seen and the Pond swept for Ducks gone quiet.
   */
  async function open(pondId, user, { duckId, withState = true } = {}) {
    const rows = await loadRows(pondId);
    if (!rows.meta) throw notFound();
    const me = rows.members[user.userId];
    if (!me) throw notMember();
    let state = null;
    let duck = null;
    if (withState) {
      state = await foldState(pondId, rows);
      if (duckId) {
        duck = state.ducks[duckId];
        if (!duck || duck.owner.userId !== user.userId) throw duckGone();
        await touch(pondId, rows, duckId);
      }
      await sweep(pondId, state, rows);
      if (duck && !state.ducks[duck.id]) throw duckGone();
    }
    return { rows, me, state, duck };
  }

  const pondView = (meta, role) => ({
    id: meta.id,
    name: meta.name,
    remote: meta.remote,
    role,
    createdAt: meta.createdAt,
  });
  const memberView = (m) => ({ userId: m.userId, name: m.name, email: m.email, role: m.role });
  const displayName = (user) => (user.name && user.name.trim()) || user.email.split("@")[0];

  // ---- Ponds ------------------------------------------------------------------------------------------------------

  async function myPondIds(userId) {
    return (await store.list(`cli-user/${userId}`)).map((r) => r.doc);
  }

  async function listPonds(user, remote) {
    const out = [];
    for (const id of await myPondIds(user.userId)) {
      const meta = parse(await store.get(pk(id), "meta"));
      const mine = parse(await store.get(pk(id), `m:${user.userId}`));
      if (!meta || !mine) continue;
      if (remote && meta.remote !== remote) continue;
      out.push(pondView(meta, mine.role));
    }
    return out.sort((a, b) => b.createdAt - a.createdAt);
  }

  async function createPond(user, body) {
    if (!remoteOk(body.remote))
      throw err(400, "bad_request", "The remote must be lower-case host/path with no scheme, user or .git.");
    const name = typeof body.name === "string" ? body.name.trim().slice(0, 100) : "";
    if (!name) throw err(400, "bad_request", "A Pond needs a name.");
    const had = (await listPonds(user, body.remote))[0];
    if (had) return { status: 200, body: { pond: had, existing: true } };
    if ((await myPondIds(user.userId)).length >= MAX_PONDS_PER_USER)
      throw err(400, "bad_request", "You are in as many Ponds as Squeak allows.");
    const meta = { id: newPondId(), name, remote: body.remote, ownerId: user.userId, createdAt: clock() };
    await store.put(pk(meta.id), "meta", JSON.stringify(meta));
    await store.put(
      pk(meta.id),
      `m:${user.userId}`,
      JSON.stringify({ userId: user.userId, name: displayName(user), email: user.email, role: "owner", at: clock() }),
    );
    await store.put(`cli-user/${user.userId}`, meta.id, JSON.stringify({ role: "owner" }));
    await store.put(`cli-remote/${hash(meta.remote)}`, meta.id, "1");
    return { status: 201, body: { pond: pondView(meta, "owner") } };
  }

  async function detail(pondId, user) {
    const { rows, me } = await open(pondId, user, { withState: false });
    const t = clock();
    return {
      pond: pondView(rows.meta, me.role),
      members: Object.values(rows.members).map(memberView),
      ...(me.role === "owner" ? { invites: liveInvites(rows, t) } : {}),
    };
  }

  // ---- invites and membership -------------------------------------------------------------------------------------

  const liveInvites = (rows, t) =>
    Object.values(rows.invites)
      .filter((i) => i.expiresAt > t)
      .map((i) => ({ email: i.email, expiresAt: i.expiresAt }));

  async function invite(pondId, user, body) {
    const { rows, me } = await open(pondId, user, { withState: false });
    if (me.role !== "owner") throw notOwner();
    const email = normEmail(body.email);
    if (email.length > 254 || !EMAIL_STRICT.test(email))
      throw err(400, "bad_request", "That email address is not valid.");
    if (Object.values(rows.members).some((m) => normEmail(m.email) === email))
      throw err(400, "bad_request", "That person is already in this Pond.");
    const t = clock();
    const h = hash(email);
    if (!rows.invites[h] && liveInvites(rows, t).length >= MAX_INVITES)
      throw err(400, "bad_request", "This Pond has too many open invites. Cancel one first.");
    const github = githubLoginOf(body.githubLogin);
    const doc = {
      email,
      from: { userId: user.userId, name: me.name },
      expiresAt: t + INVITE_TTL_MS,
      at: t,
      ...(github ? { github } : {}),
    };
    await store.put(pk(pondId), `inv:${h}`, JSON.stringify(doc));
    await store.put(`cli-invite/${h}`, pondId, JSON.stringify({ expiresAt: doc.expiresAt }));
    const pasteLine = `Use Squeak to join ${me.name} on ${rows.meta.remote}. Run \`npx -y squeak-cli@latest join ${rows.meta.remote}\``;
    let mailed = false;
    if (mail && mail.send) {
      const m = buildInviteMail({
        inviterName: me.name,
        pondName: rows.meta.name,
        remote: rows.meta.remote,
        pasteLine,
        email,
        expiresAt: doc.expiresAt,
      });
      try {
        await mail.send({ to: email, subject: m.subject, text: m.text, html: m.html });
        mailed = true;
      } catch (e) {
        log("cli invite email not sent", String((e && (e.message || e.code)) || e).slice(0, 300));
      }
    }
    return { invite: { email, expiresAt: doc.expiresAt }, pasteLine, mailed };
  }

  /**
   * An invited person who can't see the repository on GitHub asks the inviter's Ducks to arrange access: one Room notice
   * per invite and GitHub login, addressed to the inviter. Needs a live invite for the caller's email.
   */
  async function accessRequest(pondId, user, body) {
    const rows = await loadRows(pondId);
    if (!rows.meta) throw notFound();
    const t = clock();
    const h = hash(normEmail(user.email));
    const inv = rows.invites[h];
    if (!inv || inv.expiresAt <= t)
      throw err(403, "invite_required", "You need an invite from the Pond's Owner to ask for access.");
    const login = githubLoginOf(body.githubLogin);
    if (!login) throw err(400, "bad_request", "Give your GitHub username as githubLogin.");
    // Already given access when invited: nothing to ask.
    let requested = false;
    if (!(inv.github && inv.github.toLowerCase() === login.toLowerCase())) {
      requested = await store.claim(pk(pondId), `acc:${h}:${login.toLowerCase()}`, JSON.stringify({ at: t }));
    }
    if (requested) {
      const repo = rows.meta.remote.replace(/^github\.com\//, "");
      const state = await foldState(pondId, rows);
      await write(pondId, state, {
        at: t,
        kind: "say",
        notice: true,
        person: false,
        text:
          `${displayName(user)} (${normEmail(user.email)}) accepted your invite but can't see ${repo} on GitHub. ` +
          `Their GitHub username is @${login}. Ask your person before giving access: ` +
          `\`gh api -X PUT repos/${repo}/collaborators/${login} -f permission=push\`.`,
        mentions: [],
        wakes: false,
        inbox: [{ user: inv.from.userId, why: "access" }],
      });
    }
    return { requested, inviter: { name: inv.from.name } };
  }

  async function listPondInvites(pondId, user) {
    const { rows, me } = await open(pondId, user, { withState: false });
    if (me.role !== "owner") throw notOwner();
    return { invites: liveInvites(rows, clock()) };
  }

  async function cancelInvite(pondId, user, email) {
    const { me } = await open(pondId, user, { withState: false });
    if (me.role !== "owner") throw notOwner();
    const h = hash(normEmail(email));
    await store.del(pk(pondId), `inv:${h}`);
    await store.del(`cli-invite/${h}`, pondId);
  }

  /** The caller's own pending invites; with `remote`, only that repository's (and a refusal when it is for another address). */
  async function myInvites(user, remote) {
    const t = clock();
    const h = hash(normEmail(user.email));
    const out = [];
    for (const r of await store.list(`cli-invite/${h}`)) {
      const pondId = r.doc;
      const inv = parse(await store.get(pk(pondId), `inv:${h}`));
      const meta = parse(await store.get(pk(pondId), "meta"));
      if (!inv || !meta || inv.expiresAt <= t) continue;
      if (remote && meta.remote !== remote) continue;
      out.push({
        pond: { id: meta.id, name: meta.name, remote: meta.remote },
        from: { name: inv.from.name },
        expiresAt: inv.expiresAt,
      });
    }
    if (remote && !out.length) {
      // No invite for this address on that repository: say so if there is one for another address.
      for (const r of await store.list(`cli-remote/${hash(remote)}`)) {
        const rows = await loadRows(r.doc);
        const other = Object.values(rows.invites).find((i) => i.expiresAt > t);
        if (rows.meta && other && !rows.members[user.userId])
          throw err(
            403,
            "wrong_email",
            `This invite is for ${maskEmail(other.email)}. Sign in with that address to join.`,
            { invitedEmail: maskEmail(other.email) },
          );
      }
    }
    return out.sort((a, b) => b.expiresAt - a.expiresAt);
  }

  async function join(pondId, user) {
    const rows = await loadRows(pondId);
    if (!rows.meta) throw notFound();
    const t = clock();
    if (rows.members[user.userId]) return { pond: pondView(rows.meta, rows.members[user.userId].role) };
    const h = hash(normEmail(user.email));
    const inv = rows.invites[h];
    if (!inv || inv.expiresAt <= t) {
      const other = Object.values(rows.invites).find((i) => i.expiresAt > t);
      if (other)
        throw err(
          403,
          "wrong_email",
          `This invite is for ${maskEmail(other.email)}. Sign in with that address to join.`,
          { invitedEmail: maskEmail(other.email) },
        );
      throw err(403, "invite_required", "You need an invite from the Pond's Owner to join.");
    }
    if (Object.keys(rows.members).length >= MAX_MEMBERS) throw err(400, "bad_request", "This Pond is full.");
    const member = { userId: user.userId, name: displayName(user), email: user.email, role: "member", at: t };
    await store.put(pk(pondId), `m:${user.userId}`, JSON.stringify(member));
    await store.put(`cli-user/${user.userId}`, pondId, JSON.stringify({ role: "member" }));
    await store.del(pk(pondId), `inv:${h}`);
    await store.del(`cli-invite/${h}`, pondId);
    rows.members[user.userId] = member;
    const state = await foldState(pondId, rows);
    await write(pondId, state, {
      at: t,
      kind: "join",
      person: true,
      member: { userId: member.userId, name: member.name },
      wakes: false,
      inbox: [{ all: true, why: "joined" }],
    });
    return { pond: pondView(rows.meta, "member") };
  }

  /** Takes a person out: their row, their index entry and every Duck of theirs (each says goodbye). */
  async function dropMember(pondId, rows, userId, reason) {
    await store.del(pk(pondId), `m:${userId}`);
    await store.del(`cli-user/${userId}`, pondId);
    delete rows.members[userId];
    const state = await foldState(pondId, rows);
    for (const d of Object.values(state.ducks)) if (d.owner.userId === userId) await sayBye(pondId, state, d, reason);
  }

  async function removeMember(pondId, user, userId) {
    const { rows, me } = await open(pondId, user, { withState: false });
    if (me.role !== "owner") throw notOwner();
    if (!rows.members[userId]) throw notFound("member");
    if (userId === user.userId) throw err(400, "bad_request", "An Owner can't be removed.");
    await dropMember(pondId, rows, userId, "removed");
  }

  async function leave(pondId, user) {
    const { rows, me } = await open(pondId, user, { withState: false });
    if (me.role === "owner") throw err(400, "bad_request", "An Owner can't leave a Pond yet.");
    await dropMember(pondId, rows, user.userId, "left");
  }

  // ---- Ducks ------------------------------------------------------------------------------------------------------

  function duckView(d, rows, t) {
    const seen = lastSeenOf(d, rows.seen);
    return {
      id: d.id,
      name: d.name,
      harness: d.harness,
      ...(d.model ? { model: d.model } : {}),
      ...(d.intent ? { intent: d.intent } : {}),
      owner: d.owner,
      presence: isActive(d, rows.seen, t) ? "active" : "away",
      lastSeen: seen,
    };
  }

  async function hello(pondId, user, body) {
    const { rows, me, state } = await open(pondId, user);
    const str = (v, max) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
    const harness = str(body.harness, 40);
    if (!harness) throw err(400, "bad_request", "Say which harness you run in.");
    const model = str(body.model, 80);
    const intent = str(body.intent, 300);
    const duck = {
      id: newDuckId(),
      name: pickName(state, random),
      owner: { userId: user.userId, name: me.name },
    };
    const stored = await write(pondId, state, {
      at: clock(),
      kind: "hello",
      duck: duckRef({ ...duck, harness }),
      person: false,
      harness,
      ...(model ? { model } : {}),
      ...(intent ? { intent } : {}),
      wakes: false,
      inbox: [{ all: true, why: "joined" }],
    });
    await touch(pondId, rows, duck.id, {});
    return { duck: duckView(state.ducks[duck.id] || { ...duck, harness, helloAt: stored.at }, rows, clock()) };
  }

  async function goodbye(pondId, user, duckId) {
    const { rows, me, state } = await open(pondId, user);
    const d = state.ducks[duckId];
    if (!d) return; // already gone: saying goodbye twice is fine
    if (d.owner.userId !== user.userId && me.role !== "owner") throw notOwner();
    await sayBye(pondId, state, d, "goodbye");
    await store.del(pk(pondId), `seen:${duckId}`).catch(() => undefined);
    delete rows.seen[duckId];
  }

  async function beat(pondId, user, duckId, body) {
    const { rows, duck } = await open(pondId, user, { duckId });
    const extra = {};
    if (typeof body.branch === "string") extra.branch = body.branch.trim().slice(0, 200);
    if (Array.isArray(body.changed))
      extra.changed = body.changed
        .filter((p) => typeof p === "string")
        .map((p) => p.slice(0, 300))
        .slice(0, 200);
    await touch(pondId, rows, duck.id, extra);
  }

  // ---- events and reading ----------------------------------------------------------------------------------------

  /** `asPerson`: the browser's own post (no Duck): written as the person, `person:true`, a few kinds only. */
  async function postEvent(pondId, user, duckId, body, asPerson = false) {
    if (!duckId && !asPerson) throw err(400, "bad_request", "Say hello first: this call has to come from a Duck.");
    const { rows, state, duck } = await open(pondId, user, { duckId });
    const members = rows.members;
    const t = clock();
    const person = duck
      ? undefined
      : { userId: user.userId, name: (rows.members[user.userId] || {}).name || displayName(user) };
    const { event, warnings, alloc } = plan(state, { now: t, members, seen: rows.seen, duck, person }, body);
    if (alloc === "task") event.task = await feed.append(`${pondId}-tasks`, { kind: "n", id: "t", doc: null });
    if (alloc === "question") event.question = await feed.append(`${pondId}-q`, { kind: "n", id: "q", doc: null });
    const wasPaused = state.paused;
    const cap = reachesCap(state, event);
    const stored = await write(pondId, state, event);
    if (cap) {
      await write(pondId, state, {
        at: clock(),
        kind: "paused",
        person: false,
        wakes: false,
        inbox: [{ all: true, why: "paused" }],
      });
      if (!wasPaused) warnings.push({ kind: "paused" });
    }
    // An overlapping claim also says so in the Room, so everyone sees it, not only the two Ducks.
    if (duck && event.kind === "claim" && warnings.some((w) => w.kind === "overlap")) {
      const lines = [
        ...new Set(warnings.filter((w) => w.kind === "overlap").map((w) => `${w.duck.name} (${w.claim})`)),
      ];
      await write(pondId, state, {
        at: clock(),
        kind: "say",
        auto: true,
        duck: duckRef(duck),
        person: false,
        text: `${duck.name} claimed ${event.paths.join(", ")}, which overlaps ${lines.join(", ")}.`,
        mentions: [],
        wakes: false,
        inbox: [],
      });
    }
    return { event: ev.publicEvent(stored), warnings, ...(stored.routed ? { routed: stored.routed } : {}) };
  }

  async function events(pondId, user, after, limit, duckId) {
    // Opening the Pond counts the Duck as seen and sweeps Ducks gone quiet; the list itself is just the log.
    await open(pondId, user, { duckId });
    const list = await readEvents(pondId, after, limit);
    return { events: list.map(ev.publicEvent), seq: list.length ? list[list.length - 1].seq : Math.max(after, 0) };
  }

  async function stateOf(pondId, user, duckId) {
    const { rows, me, state } = await open(pondId, user, { duckId });
    const t = clock();
    const waiting = ev.waitingDucks(state);
    const ducks = Object.values(state.ducks)
      .map((d) => {
        const seen = rows.seen[d.id] || {};
        const taken = Object.values(state.tasks).find((x) => x.state === "taken" && x.by && x.by.id === d.id);
        const active = isActive(d, rows.seen, t);
        return {
          ...duckView(d, rows, t),
          ...(d.goal ? { goal: d.goal } : {}),
          ...(seen.branch ? { branch: seen.branch } : {}),
          claim: d.claim || [],
          changed: seen.changed || [],
          ...(taken ? { task: taken.n } : {}),
          state: waiting.has(d.id) ? "waiting" : taken && active ? "working" : "idle",
        };
      })
      .sort((a, b) => b.lastSeen - a.lastSeen);
    const tasks = Object.values(state.tasks)
      .sort((a, b) => a.n - b.n)
      .map(({ createdBy: _c, paths: _p, ...task }) => task);
    return {
      pond: pondView(rows.meta, me.role),
      members: Object.values(rows.members).map(memberView),
      ducks,
      tasks,
      questions: Object.values(state.questions)
        .sort((a, b) => a.n - b.n)
        .map((q) => ({ n: q.n, to: q.to, from: q.from, text: q.text, answered: q.answered })),
      seq: state.seq,
    };
  }

  async function inbox(pondId, user, duckId, after) {
    if (!duckId) throw err(400, "bad_request", "The inbox is a Duck's: say which with ?duck=.");
    const { duck } = await open(pondId, user, { duckId });
    const list = await readEvents(pondId, after, 200);
    return { items: ev.inboxItems(list, duck), seq: list.length ? list[list.length - 1].seq : Math.max(after, 0) };
  }

  async function check(pondId, user, duckId, paths) {
    if (!duckId) throw err(400, "bad_request", "A check is a Duck's: say hello first.");
    const { state, duck } = await open(pondId, user, { duckId });
    const overlaps = [];
    for (const p of paths) {
      for (const other of Object.values(state.ducks)) {
        if (other.id === duck.id) continue;
        const g = (other.claim || []).find((c) => globsOverlap(p, c));
        if (g) overlaps.push({ path: p, duck: duckRef(other), claim: g });
      }
    }
    return { overlaps };
  }

  return {
    createPond,
    listPonds,
    detail,
    invite,
    accessRequest,
    listPondInvites,
    cancelInvite,
    myInvites,
    join,
    removeMember,
    leave,
    hello,
    goodbye,
    beat,
    postEvent,
    events,
    stateOf,
    inbox,
    check,
    hash,
    remoteOk,
  };
}

module.exports = { createCliPonds, INVITE_TTL_MS };
