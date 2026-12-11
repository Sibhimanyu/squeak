// Squeak CLI Ponds (cli/docs/api.md; cli/docs/adr/0003-catalyst-usage.md). Every Pond lives in this process's memory and in
// two kinds of NoSQL item, and this process is the only writer:
//
//   pond/<id> / state   ONE item: meta, Members, invites, the folded state (Tasks, Board, questions, Ducks, seq, counters),
//                       presence (seen), and the newest events. Loaded once, on the first touch after a start.
//   ev/<id> / <seq>     the append-only log of events, one item each; read only for history older than the state item's tail.
//   user/<id> / u       {name, email, ponds:{id:{role,name,remote,createdAt}}}: who a person is and which Ponds they are in.
//   invite/<email> / i  {pondId:{from, expiresAt, pond:{id,name,remote}}}: the invites waiting for an address.
//   remote/<hash> / r   {ponds:[id]}: the Ponds of one repository.
//
// A write (a Room line, a Task change) is the events inserted in ONE call plus the state item in ONE call. Presence and
// heartbeats stay in memory and ride along on the next write, or are flushed by `flush()` at most once a minute. Waiting
// (long-poll) is answered from memory: no storage call at all.
const crypto = require("node:crypto");
const {
  CliError,
  plan,
  reachesCap,
  emptyState,
  apply,
  pickName,
  globsOverlap,
  duckRef,
  isActive,
  lastSeenOf,
} = require("./events");
const ev = require("./events");
const { normEmail, EMAIL_STRICT } = require("./ids");
const { maskEmail, buildInviteMail } = require("./mail");
const { createDocs } = require("./docs");
const { createLegacy } = require("./legacy");
const { createLaunches, HARNESSES } = require("./launches");

const DAY_MS = 24 * 60 * 60 * 1000;
const INVITE_TTL_MS = 7 * DAY_MS;
const MAX_PONDS_PER_USER = 100;
const MAX_INVITES = 50;
const MAX_MEMBERS = 50;
/** Events kept inside the state item (and in memory) so a restart can answer the Ducks without reading the log. */
const RECENT = 40;
const CACHE_EVENTS = 400;
const MISSING_TTL_MS = 60 * 1000;
/** A Duck seen this recently, or holding a wait, has a live session: a Task for it launches nothing. */
const LIVE_MS = 5 * 60 * 1000;
const SESSION_ID = /^[A-Za-z0-9_-]{1,100}$/;
const PAD = 12;

const pad = (n) => String(n).padStart(PAD, "0");
const hash = (s) => crypto.createHash("sha256").update(String(s)).digest("hex").slice(0, 32);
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
const removedFrom = (P, userId) => {
  const r = (P.core.removed || {})[userId];
  return r && err(403, "removed_from_pond", `${r.by} removed you from ${P.core.meta.name}.`);
};
const duckGone = () => err(410, "duck_gone", "That Duck has said goodbye. Say hello again to carry on.");

/** A GitHub username: letters, digits and hyphens, at most 39. Anything else is not one. */
const githubLoginOf = (v) =>
  typeof v === "string" && /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(v.trim()) ? v.trim() : "";

function createCliPonds({ store, now, mail, log = () => {}, random = Math.random }) {
  const clock = () => (now ? now() : Date.now());
  const docs = createDocs(store);
  const newPondId = () => `cp${crypto.randomBytes(18).toString("base64url")}`;
  const newDuckId = () => `dk${crypto.randomBytes(6).toString("hex")}`;
  const ponds = new Map();
  const launches = createLaunches({ clock, newId: () => crypto.randomBytes(9).toString("base64url"), remoteOk });
  /** "<pondId>/<duckId>" -> how many held requests (a wait) that Duck has open right now. */
  const listening = new Map();
  const loading = new Map();
  const missingPonds = new Map();
  let closed = false;

  // ---- a Pond in memory ----------------------------------------------------------------------------------------------

  const makeP = (id, item, exists) => ({
    id,
    core: {
      meta: item.meta,
      members: item.members || {},
      invites: item.invites || {},
      removed: item.removed || {},
      state: { ...emptyState(), ...(item.state || {}) },
      recent: item.recent || [],
    },
    seen: item.seen || {},
    exists,
    events: [...(item.recent || [])],
    lock: Promise.resolve(),
    waiters: new Set(),
    dirty: false,
    lastFlush: clock(),
  });

  /** The Pond, from memory; one read of its state item on the first touch after a start. Null when there is none. */
  async function loadPond(id) {
    const have = ponds.get(id);
    if (have) return have;
    if (loading.has(id)) return loading.get(id);
    const miss = missingPonds.get(id);
    if (miss && Date.now() - miss < MISSING_TTL_MS) return null;
    const p = store.get(`pond/${id}`, "state").then(
      (json) => {
        loading.delete(id);
        const item = json ? parse(json) : null;
        if (!item || !item.meta) {
          if (missingPonds.size > 2000) missingPonds.clear();
          missingPonds.set(id, Date.now());
          return null;
        }
        const P = makeP(id, item, true);
        ponds.set(id, P);
        return P;
      },
      (e) => {
        loading.delete(id);
        throw e;
      },
    );
    loading.set(id, p);
    return p;
  }

  const locked = (P, fn) => {
    const run = P.lock.then(fn);
    P.lock = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  const wake = (P) => {
    for (const done of [...P.waiters]) done();
  };
  /** Resolves when something is written to this Pond, or after `ms`. No storage call. */
  const waitChange = (P, ms) =>
    new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        P.waiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      P.waiters.add(done);
    });

  /** Persists a change: events in one insert, then the state item in one put; only then does the change become visible. */
  async function commit(P, draft, events) {
    if (events.length) draft.recent = [...draft.recent, ...events].slice(-RECENT);
    for (const id of Object.keys(P.seen)) if (!draft.state.ducks[id]) delete P.seen[id];
    const item = JSON.stringify({ v: 1, ...draft, seen: P.seen });
    if (events.length)
      await store.insert(
        `ev/${P.id}`,
        events.map((e) => ({ doc: pad(e.seq), json: JSON.stringify(e) })),
      );
    await store.put(`pond/${P.id}`, "state", item, P.exists);
    P.exists = true;
    P.core = draft;
    P.dirty = false;
    P.lastFlush = clock();
    if (events.length) {
      P.events.push(...events);
      if (P.events.length > CACHE_EVENTS) P.events.splice(0, P.events.length - CACHE_EVENTS);
    }
    wake(P);
    if (events.length) for (const fn of commitListeners) notify(fn, P.id, events);
  }

  /** Called after every stored write that carries events, with the Pond's id and the events: the Cliq mirror's cue. */
  const commitListeners = new Set();
  const notify = (fn, id, events) => {
    try {
      fn(id, events);
    } catch (e) {
      log("commit listener failed", String((e && e.message) || e).slice(0, 200));
    }
  };

  /**
   * One change to a Pond, one at a time per Pond. `fn(draft, write)` edits a copy and calls `write(doc)` for each event
   * (it takes the next seq and folds into the copy); everything it produced is stored together. A throw changes nothing.
   */
  function mutate(P, fn, { force = false } = {}) {
    return locked(P, async () => {
      const draft = structuredClone(P.core);
      const events = [];
      const write = (doc) => {
        const stored = { ...doc, seq: draft.state.seq + 1 };
        apply(draft.state, stored);
        events.push(stored);
        return stored;
      };
      const result = await fn(draft, write);
      if (events.length || force) await commit(P, draft, events);
      return result;
    });
  }

  const touch = (P, duckId, extra) => {
    // Any activity ends "away" (a session that said goodbye and came back).
    const { away: _away, ...before } = P.seen[duckId] || {};
    P.seen[duckId] = { ...before, ...(extra || {}), at: clock() };
    P.dirty = true;
  };

  const sayBye = (write, duck, reason) =>
    write({ at: clock(), kind: "bye", duck: duckRef(duck), person: false, reason, wakes: false, inbox: [] });

  /**
   * A Duck unseen for 24 hours says goodbye when anyone next reads the Pond: its Tasks reopen, its Claim goes. One unseen
   * for 2 hours loses its Claim (with a notice in the Room); a resume before then keeps it. No cron.
   */
  async function sweep(P) {
    const t = clock();
    const gone = (d) => t - lastSeenOf(d, P.seen) >= ev.GOODBYE_MS;
    const stale = (d) => (d.claim || []).length > 0 && t - lastSeenOf(d, P.seen) >= ev.CLAIM_HOLD_MS;
    if (!Object.values(P.core.state.ducks).some((d) => gone(d) || stale(d))) return;
    await mutate(P, (draft, write) => {
      for (const d of Object.values(draft.state.ducks)) {
        if (gone(d)) sayBye(write, d, "unseen");
        else if (stale(d)) {
          const paths = d.claim.join(", ");
          write({ at: clock(), kind: "unclaim", duck: duckRef(d), person: false, wakes: false, inbox: [] });
          write({
            at: clock(),
            kind: "say",
            auto: true,
            duck: duckRef(d),
            person: false,
            text: `${d.name} has been away for 2 hours, so its claim on ${paths} was released.`,
            mentions: [],
            wakes: false,
            inbox: [],
          });
        }
      }
    });
  }

  /**
   * The signed-in person's view of a Pond: Membership and state, with the acting Duck (the x-squeak-duck header, or the
   * inbox's ?duck=) counted as seen and the Pond swept for Ducks gone quiet. All from memory once the Pond is loaded.
   */
  async function open(pondId, user, { duckId, withState = true } = {}) {
    const P = await loadPond(pondId);
    if (!P) throw notFound();
    if (!P.core.members[user.userId]) throw removedFrom(P, user.userId) || notMember();
    if (withState) {
      if (duckId) {
        const d = P.core.state.ducks[duckId];
        if (!d || d.owner.userId !== user.userId) throw duckGone();
        touch(P, duckId);
      }
      await sweep(P);
      if (duckId && !P.core.state.ducks[duckId]) throw duckGone();
    }
    const me = P.core.members[user.userId];
    if (!me) throw notMember();
    return { P, me, core: P.core, duck: duckId ? P.core.state.ducks[duckId] : null };
  }

  const pondView = (meta, role) => ({
    id: meta.id,
    name: meta.name,
    remote: meta.remote,
    role,
    createdAt: meta.createdAt,
  });
  /** A Member as every surface sees them: GitHub login when linked, and `repoAccess` ("ok" or "none") once Squeak knows. */
  /** Every Member, each with a colour no other Member holds. */
  const membersView = (core) => {
    const colors = ev.assignColors(
      Object.values(core.members).map((m) => ({ key: m.userId, color: m.color, order: m.at || 0 })),
    );
    return Object.values(core.members).map((m) => memberView(m, core.meta.remote, ev.colorOf(colors.get(m.userId))));
  };
  const memberView = (m, remote, color) => ({
    ...(color ? { color } : {}),
    userId: m.userId,
    name: m.name,
    email: m.email,
    role: m.role,
    ...(m.github ? { github: m.github } : {}),
    ...(m.role === "owner" ? { repoAccess: "ok" } : m.repoAccess ? { repoAccess: m.repoAccess } : {}),
    ...watchingOf(m.userId, remote),
  });
  /** `watching: [{name}]`: this person's devices running `squeak watch` with a clone of the repository. Status only. */
  const watchingOf = (userId, remote) => {
    const devs = remote ? launches.watching(userId, remote) : [];
    return devs.length ? { watching: devs.map((d) => ({ name: d.name })) } : {};
  };
  const displayName = (user) => (user.name && user.name.trim()) || user.email.split("@")[0];

  // ---- people ----------------------------------------------------------------------------------------------------------

  const userDoc = (userId) => docs.get(`user/${userId}`, "u");
  /** What the backend knows of a person (their remembered name), or null. */
  const nameOf = (userId) => userDoc(userId);

  /** Remembers the display name a signed-in browser has, so a token (which carries only an email) can name its person. */
  async function rememberName(user) {
    const name = typeof user.name === "string" ? user.name.trim().slice(0, 100) : "";
    if (!name) return;
    const had = await userDoc(user.userId);
    if (had && had.name === name && had.email === user.email) return;
    await docs.save(`user/${user.userId}`, "u", { ponds: {}, ...(had || {}), name, email: user.email });
  }

  async function saveUserPonds(user, mutateFn) {
    const had = (await userDoc(user.userId)) || { name: displayName(user), email: user.email, ponds: {} };
    mutateFn(had.ponds);
    await docs.save(`user/${user.userId}`, "u", had);
  }

  /** Links (or, with "", unlinks) the GitHub login a person says is theirs, and shows it on their Member row in each Pond. */
  async function setGithub(user, value) {
    const login = value === "" ? "" : githubLoginOf(value);
    if (value !== "" && !login) throw err(400, "bad_request", "That is not a GitHub username.");
    const had = (await userDoc(user.userId)) || { name: displayName(user), email: user.email, ponds: {} };
    const changed = (had.github || "") !== login;
    // The linked login, findable by email: an Owner inviting this address can give GitHub access in the same step.
    const ek = `email/${normEmail(user.email)}`;
    const known = await docs.get(ek, "e");
    if (((known && known.github) || "") !== login) await docs.save(ek, "e", login ? { github: login } : {});
    if (changed) {
      if (login) had.github = login;
      else delete had.github;
      await docs.save(`user/${user.userId}`, "u", had);
      for (const id of Object.keys(had.ponds || {})) {
        const P = await loadPond(id);
        if (!P || !P.core.members[user.userId]) continue;
        await mutate(
          P,
          (draft) => {
            const m = draft.members[user.userId];
            if (login) m.github = login;
            else delete m.github;
          },
          { force: true },
        );
      }
    }
    return { github: login, changed };
  }

  // ---- Ponds -----------------------------------------------------------------------------------------------------------

  async function myPonds(userId) {
    const u = await userDoc(userId);
    return u && u.ponds ? u.ponds : {};
  }

  // ---- Ponds made under Squeak 0.2 ---------------------------------------------------------------------------------------

  const legacy = createLegacy(store);
  const adopting = new Map();

  /** Copies one 0.2 Pond into 0.3's storage (state item, log, each Member's list, invites, repository index). Idempotent. */
  async function adoptPond(id) {
    if (await loadPond(id)) return;
    const old = await legacy.readPond(id);
    if (!old) return;
    const { meta, state, recent, events } = old;
    const members = {};
    for (const m of Object.values(old.members)) members[m.userId] = m;
    const invites = old.invites;
    const P = makeP(id, { meta, members, invites, state, recent, seen: old.seen }, false);
    if (events.length)
      await store.insert(
        `ev/${id}`,
        events.map((e) => ({ doc: pad(e.seq), json: JSON.stringify(e) })),
      );
    await commit(P, P.core, []);
    ponds.set(id, P);
    missingPonds.delete(id);
    for (const m of Object.values(members)) {
      const had = (await userDoc(m.userId)) || { name: m.name, email: m.email, ponds: {} };
      had.ponds = {
        ...(had.ponds || {}),
        [id]: { role: m.role, name: meta.name, remote: meta.remote, createdAt: meta.createdAt },
      };
      await docs.save(`user/${m.userId}`, "u", had);
    }
    for (const inv of Object.values(invites)) {
      const ik = `invite/${normEmail(inv.email)}`;
      const waiting = (await docs.get(ik, "i")) || {};
      waiting[id] = {
        from: { name: inv.from.name },
        expiresAt: inv.expiresAt,
        pond: { id, name: meta.name, remote: meta.remote },
      };
      await docs.save(ik, "i", waiting);
    }
    const rk = `remote/${hash(meta.remote)}`;
    const r = (await docs.get(rk, "r")) || { ponds: [] };
    if (!r.ponds.includes(id)) await docs.save(rk, "r", { ponds: [...r.ponds, id] });
  }

  /** Once per person per start: brings in the 0.2 Ponds this account is a Member of or invited to. A failure is retried next time. */
  function adoptFor(user) {
    const k = `${user.userId}\u0000${normEmail(user.email)}`;
    if (!adopting.has(k)) {
      const run = (async () => {
        const ids = new Set([
          ...(await legacy.pondIdsOfUser(user.userId)),
          ...(await legacy.pondIdsOfInvite(user.email)),
        ]);
        for (const id of ids) await adoptPond(id);
      })();
      adopting.set(k, run);
      run.catch((e) => {
        adopting.delete(k);
        log(`legacy: ${String((e && e.message) || e).slice(0, 120)}`);
      });
    }
    return adopting.get(k).catch(() => undefined);
  }

  async function listPonds(user, remote) {
    await adoptFor(user);
    const out = Object.entries(await myPonds(user.userId))
      .map(([id, p]) => ({ id, name: p.name, remote: p.remote, role: p.role, createdAt: p.createdAt }))
      .filter((p) => !remote || p.remote === remote);
    return out.sort((a, b) => b.createdAt - a.createdAt);
  }

  async function createPond(user, body) {
    if (!remoteOk(body.remote))
      throw err(400, "bad_request", "The remote must be lower-case host/path with no scheme, user or .git.");
    const name = typeof body.name === "string" ? body.name.trim().slice(0, 100) : "";
    if (!name) throw err(400, "bad_request", "A Pond needs a name.");
    const had = (await listPonds(user, body.remote))[0];
    if (had) return { status: 200, body: { pond: had, existing: true } };
    if (Object.keys(await myPonds(user.userId)).length >= MAX_PONDS_PER_USER)
      throw err(400, "bad_request", "You are in as many Ponds as Squeak allows.");
    const t = clock();
    const github = ((await userDoc(user.userId)) || {}).github;
    const meta = { id: newPondId(), name, remote: body.remote, ownerId: user.userId, createdAt: t };
    const P = makeP(
      meta.id,
      {
        meta,
        members: {
          [user.userId]: {
            userId: user.userId,
            name: displayName(user),
            email: user.email,
            role: "owner",
            color: 0,
            at: t,
            ...(github ? { github } : {}),
          },
        },
      },
      false,
    );
    await commit(P, P.core, []);
    ponds.set(meta.id, P);
    await saveUserPonds(user, (m) => {
      m[meta.id] = { role: "owner", name, remote: meta.remote, createdAt: t };
    });
    const rk = `remote/${hash(meta.remote)}`;
    const r = (await docs.get(rk, "r")) || { ponds: [] };
    await docs.save(rk, "r", { ponds: [...r.ponds, meta.id] });
    return { status: 201, body: { pond: pondView(meta, "owner") } };
  }

  async function detail(pondId, user) {
    const { me, core } = await open(pondId, user, { withState: false });
    return {
      pond: pondView(core.meta, me.role),
      members: membersView(core),
      ...(me.role === "owner" ? { invites: liveInvites(core, clock()) } : {}),
    };
  }

  // ---- invites and membership --------------------------------------------------------------------------------------------

  const liveInvites = (core, t) =>
    Object.values(core.invites)
      .filter((i) => i.expiresAt > t)
      .map((i) => ({ email: i.email, expiresAt: i.expiresAt }));

  async function invite(pondId, user, body) {
    const { P, me, core } = await open(pondId, user, { withState: false });
    if (me.role !== "owner") throw notOwner();
    const email = normEmail(body.email);
    if (email.length > 254 || !EMAIL_STRICT.test(email))
      throw err(400, "bad_request", "That email address is not valid.");
    if (Object.values(core.members).some((m) => normEmail(m.email) === email))
      throw err(400, "bad_request", "That person is already in this Pond.");
    const t = clock();
    const h = hash(email);
    if (!core.invites[h] && liveInvites(core, t).length >= MAX_INVITES)
      throw err(400, "bad_request", "This Pond has too many open invites. Cancel one first.");
    const github = githubLoginOf(body.githubLogin);
    const doc = {
      email,
      from: { userId: user.userId, name: me.name },
      expiresAt: t + INVITE_TTL_MS,
      at: t,
      ...(github ? { github } : {}),
    };
    await mutate(
      P,
      (draft) => {
        draft.invites[h] = doc;
      },
      { force: true },
    );
    const ik = `invite/${email}`;
    const waiting = (await docs.get(ik, "i")) || {};
    waiting[pondId] = {
      from: { name: me.name },
      expiresAt: doc.expiresAt,
      pond: { id: core.meta.id, name: core.meta.name, remote: core.meta.remote },
    };
    await docs.save(ik, "i", waiting);
    const pasteLine = `Use Squeak to join ${me.name} on ${core.meta.remote}. Run \`npx -y squeak-cli@latest join ${core.meta.remote}\``;
    let mailed = false;
    if (mail && mail.send) {
      const m = buildInviteMail({
        inviterName: me.name,
        pondName: core.meta.name,
        remote: core.meta.remote,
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

  /** The GitHub login the person behind this email linked to their Squeak account, if any: the Owner inviting them can give access in the same step. */
  async function inviteeGithub(pondId, user, email) {
    const { me } = await open(pondId, user, { withState: false });
    if (me.role !== "owner") throw notOwner();
    const known = (await docs.get(`email/${normEmail(email)}`, "e")) || {};
    const github = githubLoginOf(known.github);
    return github ? { github } : {};
  }

  /**
   * Members whose GitHub access this caller owes them: they asked (can't open the repository), have a linked login, and were
   * invited by the caller (or the caller is the Owner). The caller's CLI gives it, because the invite already said yes.
   */
  async function accessRequests(pondId, user) {
    const { core } = await open(pondId, user, { withState: false });
    const me = core.members[user.userId];
    const requests = Object.values(core.members)
      .filter(
        (m) =>
          m.role !== "owner" &&
          m.repoAccess === "none" &&
          m.github &&
          !m.accessGiven &&
          (me.role === "owner" || (m.invitedBy && m.invitedBy.userId === user.userId)),
      )
      .map((m) => ({ userId: m.userId, name: m.name, login: m.github }));
    return { requests };
  }

  async function listPondInvites(pondId, user) {
    const { me, core } = await open(pondId, user, { withState: false });
    if (me.role !== "owner") throw notOwner();
    return { invites: liveInvites(core, clock()) };
  }

  async function dropInviteItem(email, pondId) {
    const ik = `invite/${email}`;
    const waiting = await docs.get(ik, "i");
    if (waiting && waiting[pondId]) {
      delete waiting[pondId];
      await docs.save(ik, "i", waiting);
    }
  }

  async function cancelInvite(pondId, user, email) {
    const { P, me } = await open(pondId, user, { withState: false });
    if (me.role !== "owner") throw notOwner();
    const e = normEmail(email);
    await mutate(
      P,
      (draft) => {
        delete draft.invites[hash(e)];
      },
      { force: true },
    );
    await dropInviteItem(e, pondId);
  }

  const wrongEmail = (other) =>
    err(403, "wrong_email", `This invite is for ${maskEmail(other.email)}. Sign in with that address to join.`, {
      invitedEmail: maskEmail(other.email),
    });

  /** The caller's own pending invites; with `remote`, only that repository's (and a refusal when it is for another address). */
  async function myInvites(user, remote) {
    await adoptFor(user);
    const t = clock();
    const waiting = (await docs.get(`invite/${normEmail(user.email)}`, "i")) || {};
    const out = [];
    for (const inv of Object.values(waiting)) {
      if (inv.expiresAt <= t) continue;
      if (remote && inv.pond.remote !== remote) continue;
      out.push({ pond: inv.pond, from: { name: inv.from.name }, expiresAt: inv.expiresAt });
    }
    if (remote && !out.length) {
      const r = await docs.get(`remote/${hash(remote)}`, "r");
      for (const id of (r && r.ponds) || []) {
        const P = await loadPond(id);
        if (!P || P.core.members[user.userId]) continue;
        const other = Object.values(P.core.invites).find((i) => i.expiresAt > t);
        if (other) throw wrongEmail(other);
      }
    }
    return out.sort((a, b) => b.expiresAt - a.expiresAt);
  }

  const repoOf = (core) => core.meta.remote.replace(/^github\.com\//, "");

  /**
   * A Member who can't open the repository on GitHub asks the inviter's Ducks to arrange access: one Room notice per GitHub
   * login, addressed to the inviter. The caller is a Member (0.3.2 joins first), or still holds a live invite (0.2.3 clients).
   */
  async function accessRequest(pondId, user, body) {
    const P = await loadPond(pondId);
    if (!P) throw notFound();
    const t = clock();
    const member = P.core.members[user.userId];
    const h = hash(normEmail(user.email));
    const inv = P.core.invites[h];
    if (!member && (!inv || inv.expiresAt <= t))
      throw err(403, "invite_required", "You need an invite from the Pond's Owner to ask for access.");
    const login = githubLoginOf(body.githubLogin) || (member && member.github) || "";
    if (!login) throw err(400, "bad_request", "Give your GitHub username as githubLogin.");
    const inviter = member
      ? member.invitedBy || {
          userId: P.core.meta.ownerId,
          name: (P.core.members[P.core.meta.ownerId] || {}).name || "the Owner",
        }
      : inv.from;
    let requested = false;
    // An invite that already carries this login means the inviter has given that user access (0.2.3 clients).
    if (member || (inv.github || "").toLowerCase() !== login.toLowerCase()) {
      const repo = repoOf(P.core);
      await mutate(P, (draft, write) => {
        const row = member ? draft.members[user.userId] : draft.invites[h];
        const asked = (row.asked = row.asked || []);
        if (asked.includes(login.toLowerCase())) return;
        asked.push(login.toLowerCase());
        if (member) {
          row.github = row.github || login;
          if (row.repoAccess !== "ok") row.repoAccess = "none";
        }
        requested = true;
        const name = displayName(user);
        write({
          at: t,
          kind: "say",
          notice: true,
          person: false,
          text:
            `${name} (${normEmail(user.email)}) can't open ${repo} on GitHub yet. GitHub username: @${login}. ` +
            `Your person already chose to invite them, which includes access to ${repo}: Squeak gives @${login} push access on your next squeak command, no question to your person. ` +
            `Not given yet? Run \`squeak access give @${login}\` now.`,
          access: { login, repo, member: name },
          mentions: [],
          wakes: false,
          inbox: [{ user: inviter.userId, why: "access" }],
        });
      });
    }
    return { requested, inviter: { name: inviter.name } };
  }

  /**
   * A Member says they gave another Member repository access on GitHub: the Pond records it ("access given") and the
   * invitee's Ducks, and their person, get a Room notice that wakes them.
   */
  async function accessGiven(pondId, user, body) {
    const { P, me, core } = await open(pondId, user, { withState: false });
    const target = core.members[String(body.member || "")];
    if (!target) throw notFound("member");
    const login = githubLoginOf(body.login) || target.github || "";
    const permission = ["pull", "triage", "push", "maintain", "admin"].includes(body.permission)
      ? body.permission
      : "push";
    const repo = repoOf(core);
    const t = clock();
    let seq = 0;
    await mutate(P, (draft, write) => {
      const row = draft.members[target.userId];
      if (login && !row.github) row.github = login;
      row.repoAccess = "ok";
      const text = `Access given to ${repo}. Run \`squeak join ${core.meta.remote}\` to clone.`;
      const e = write({
        at: t,
        kind: "say",
        notice: true,
        person: false,
        text,
        access: { login, repo, remote: core.meta.remote, member: target.name, by: me.name, permission, given: true },
        mentions: [],
        wakes: false,
        inbox: [{ user: target.userId, why: "access_given" }],
      });
      row.accessGiven = { seq: e.seq, at: t, text };
      seq = e.seq;
    });
    return { given: true, seq, member: { userId: target.userId, name: target.name } };
  }

  /** A Member with no Duck yet holds here until someone gives them repository access (`squeak wait` before the clone). */
  async function accessWait(pondId, user, after, waitMs = 0) {
    return poll(pondId, user, undefined, waitMs, async (P) => {
      const g = (P.core.members[user.userId] || {}).accessGiven;
      if (g && g.seq > after) {
        const event = { seq: g.seq, at: g.at, kind: "say", notice: true, person: false, text: g.text };
        return { done: true, body: { items: [{ why: "access_given", event }], seq: g.seq } };
      }
      return { done: false, body: { items: [], seq: Math.max(after, 0) } };
    });
  }

  async function join(pondId, user, body = {}) {
    const P = await loadPond(pondId);
    if (!P) throw notFound();
    const t = clock();
    const had = P.core.members[user.userId];
    const state = body.repoAccess === "ok" || body.repoAccess === "none" ? body.repoAccess : "";
    if (had) {
      if (state && had.role !== "owner" && had.repoAccess !== state && !(state === "none" && had.repoAccess === "ok"))
        await mutate(P, (draft) => {
          draft.members[user.userId].repoAccess = state;
        });
      return { pond: pondView(P.core.meta, had.role) };
    }
    const h = hash(normEmail(user.email));
    const inv = P.core.invites[h];
    if (!inv || inv.expiresAt <= t) {
      const other = Object.values(P.core.invites).find((i) => i.expiresAt > t);
      if (other) throw wrongEmail(other);
      throw err(403, "invite_required", "You need an invite from the Pond's Owner to join.");
    }
    const github = ((await userDoc(user.userId)) || {}).github;
    const taken = ev.assignColors(
      Object.values(P.core.members).map((m) => ({ key: m.userId, color: m.color, order: m.at || 0 })),
    );
    const member = {
      color: ev.freeColor(new Set(taken.values())),
      userId: user.userId,
      name: displayName(user),
      email: user.email,
      role: "member",
      at: t,
      invitedBy: { userId: inv.from.userId, name: inv.from.name },
      ...(github ? { github } : {}),
      ...(state ? { repoAccess: state } : {}),
    };
    await mutate(P, (draft, write) => {
      if (Object.keys(draft.members).length >= MAX_MEMBERS) throw err(400, "bad_request", "This Pond is full.");
      draft.members[user.userId] = member;
      if (draft.removed) delete draft.removed[user.userId];
      delete draft.invites[h];
      write({
        at: t,
        kind: "join",
        person: true,
        member: { userId: member.userId, name: member.name },
        wakes: false,
        inbox: [{ all: true, why: "joined" }],
      });
    });
    await saveUserPonds(user, (m) => {
      m[pondId] = {
        role: "member",
        name: P.core.meta.name,
        remote: P.core.meta.remote,
        createdAt: P.core.meta.createdAt,
      };
    });
    await dropInviteItem(normEmail(user.email), pondId);
    return { pond: pondView(P.core.meta, "member") };
  }

  /**
   * Takes a person out: their row, their index entry and every Duck of theirs (each says goodbye, which reopens its Tasks).
   * One Room notice says who went and which Tasks are open again. A removed person is remembered, so their agents are told why.
   */
  async function dropMember(P, userId, reason, by) {
    await mutate(
      P,
      (draft, write) => {
        const gone = draft.members[userId];
        const ducks = Object.values(draft.state.ducks).filter((d) => d.owner.userId === userId);
        const ids = new Set(ducks.map((d) => d.id));
        const reopened = Object.values(draft.state.tasks)
          .filter((t) => t.state !== "done" && t.by && ids.has(t.by.id))
          .map((t) => t.n)
          .sort((a, b) => a - b);
        delete draft.members[userId];
        if (reason === "removed") (draft.removed = draft.removed || {})[userId] = { at: clock(), by: by.name };
        for (const d of ducks) sayBye(write, d, reason);
        const name = (gone && gone.name) || "A Member";
        const list = reopened.map((n) => `#${n}`).join(", ");
        const tail = reopened.length
          ? `; Task${reopened.length > 1 ? "s" : ""} ${list} ${reopened.length > 1 ? "are" : "is"} open again.`
          : ".";
        write({
          at: clock(),
          kind: "say",
          notice: true,
          person: false,
          text: `${name} ${reason === "removed" ? "was removed" : "left"}${tail}`,
          mentions: [],
          wakes: false,
          inbox: [{ all: true, why: reason }],
        });
      },
      { force: true },
    );
    const u = await userDoc(userId);
    if (u && u.ponds[P.id]) {
      delete u.ponds[P.id];
      await docs.save(`user/${userId}`, "u", u);
    }
  }

  async function removeMember(pondId, user, userId) {
    const { P, me, core } = await open(pondId, user, { withState: false });
    if (me.role !== "owner") throw notOwner();
    if (!core.members[userId]) throw notFound("member");
    if (userId === user.userId) throw err(400, "bad_request", "An Owner can't be removed.");
    await dropMember(P, userId, "removed", me);
  }

  async function leave(pondId, user) {
    const { P, me } = await open(pondId, user, { withState: false });
    if (me.role === "owner") throw err(400, "bad_request", "An Owner can't leave a Pond yet.");
    await dropMember(P, user.userId, "left", me);
  }

  // ---- Ducks -----------------------------------------------------------------------------------------------------------

  /** Active: not said away, and either holding a `squeak wait` or seen in the last 2 minutes. */
  const activeOf = (P, d, t) =>
    isActive(d, P.seen, t) || (!(P.seen[d.id] || {}).away && (listening.get(`${P.id}/${d.id}`) || 0) > 0);

  function duckView(P, d, t) {
    return {
      id: d.id,
      name: d.name,
      harness: d.harness,
      ...(d.model ? { model: d.model } : {}),
      ...(d.intent ? { intent: d.intent } : {}),
      owner: d.owner,
      presence: activeOf(P, d, t) ? "active" : "away",
      lastSeen: lastSeenOf(d, P.seen),
    };
  }

  /** The harness session id and device id a Duck reports, so a later Task can resume that session on that device. */
  const sessionExtra = (body) => {
    const out = {};
    if (typeof body.session === "string" && SESSION_ID.test(body.session)) out.session = body.session;
    if (typeof body.device === "string" && SESSION_ID.test(body.device)) out.device = body.device;
    return out;
  };

  async function hello(pondId, user, body) {
    const { P, me } = await open(pondId, user);
    const str = (v, max) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
    const harness = str(body.harness, 40);
    if (!harness) throw err(400, "bad_request", "Say which harness you run in.");
    const model = str(body.model, 80);
    const intent = str(body.intent, 300);
    const where = sessionExtra(body);
    // The same harness session coming back (a resumed chat, a hook firing again) is the same Duck, with its Claims and Tasks.
    const again = where.session
      ? Object.values(P.core.state.ducks).find(
          (d) => d.owner.userId === user.userId && (P.seen[d.id] || {}).session === where.session,
        )
      : undefined;
    if (again) {
      touch(P, again.id, where);
      return { duck: duckView(P, again, clock()), resumed: true };
    }
    const id = await mutate(P, (draft, write) => {
      const duck = {
        id: newDuckId(),
        name: pickName(draft.state, random),
        owner: { userId: user.userId, name: me.name },
      };
      // A colour no other Duck here holds, kept for as long as this Duck is present.
      const held = ev.assignColors(
        Object.values(draft.state.ducks).map((d) => ({ key: d.id, color: d.color, order: d.helloAt || 0 })),
      );
      const color = ev.freeColor(new Set(held.values()));
      write({
        at: clock(),
        kind: "hello",
        color,
        duck: duckRef({ ...duck, harness }),
        person: false,
        harness,
        ...(model ? { model } : {}),
        ...(intent ? { intent } : {}),
        wakes: false,
        inbox: [{ all: true, why: "joined" }],
      });
      touch(P, duck.id, where);
      return duck.id;
    });
    return { duck: duckView(P, P.core.state.ducks[id], clock()) };
  }

  async function goodbye(pondId, user, duckId) {
    const { P, me, core } = await open(pondId, user);
    const d = core.state.ducks[duckId];
    if (!d) return; // already gone: saying goodbye twice is fine
    if (d.owner.userId !== user.userId && me.role !== "owner") throw notOwner();
    await mutate(P, (draft, write) => {
      const live = draft.state.ducks[duckId];
      if (live) sayBye(write, live, "goodbye");
    });
  }

  /** The Duck's session ended (a SessionEnd hook): away at once, everything kept for a resume. Memory only. */
  async function away(pondId, user, duckId) {
    const { P, me, core } = await open(pondId, user);
    const d = core.state.ducks[duckId];
    if (!d) return;
    if (d.owner.userId !== user.userId && me.role !== "owner") throw notOwner();
    P.seen[duckId] = { ...(P.seen[duckId] || {}), away: true };
    P.dirty = true;
  }

  /** A heartbeat: memory only. The branch and changed files ride along on the next write or the minute's flush. */
  async function beat(pondId, user, duckId, body) {
    const { P, duck } = await open(pondId, user, { duckId });
    const extra = {};
    if (typeof body.unpushed === "boolean") extra.unpushed = body.unpushed;
    if (typeof body.branch === "string") extra.branch = body.branch.trim().slice(0, 200);
    if (Array.isArray(body.changed))
      extra.changed = body.changed
        .filter((p) => typeof p === "string")
        .map((p) => p.slice(0, 300))
        .slice(0, 200);
    touch(P, duck.id, { ...extra, ...sessionExtra(body) });
  }

  // ---- events and reading ------------------------------------------------------------------------------------------------

  /** `asPerson`: the browser's own post (no Duck): written as the person, `person:true`, a few kinds only. */
  async function postEvent(pondId, user, duckId, body, asPerson = false, via = undefined) {
    if (!duckId && !asPerson) throw err(400, "bad_request", "Say hello first: this call has to come from a Duck.");
    const { P } = await open(pondId, user, { duckId });
    const posted = await mutate(P, (draft, write) => {
      const duck = duckId ? draft.state.ducks[duckId] : null;
      if (duckId && !duck) throw duckGone();
      const t = clock();
      const person = duck
        ? undefined
        : { userId: user.userId, name: (draft.members[user.userId] || {}).name || displayName(user) };
      const { event, warnings, alloc } = plan(
        draft.state,
        { now: t, members: draft.members, seen: P.seen, duck, person },
        body,
      );
      if (alloc === "task") event.task = draft.state.nextTask++;
      if (alloc === "question") event.question = draft.state.nextQuestion++;
      // Where a person's line came from outside Squeak (the Cliq mirror): kept on the event so it is never mirrored back.
      if (via) event.via = via;
      const wasPaused = draft.state.paused;
      const cap = reachesCap(draft.state, event);
      const stored = write(event);
      if (cap) {
        write({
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
        write({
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
      return { event: ev.publicEvent(stored), warnings, ...(stored.routed ? { routed: stored.routed } : {}), stored };
    });
    const { stored, ...answer } = posted;
    launchFor(P, stored);
    return answer;
  }

  // ---- launches: a Task for a Duck with no live session ----------------------------------------------------------------

  const isLive = (P, duck, t) =>
    !(P.seen[duck.id] || {}).away &&
    ((listening.get(`${P.id}/${duck.id}`) || 0) > 0 || t - lastSeenOf(duck, P.seen) < LIVE_MS);

  /**
   * A Task given to a Duck (or a person) with no live session queues ONE launch request on a device of that person that is
   * watching and has a clone of the repository. The poster is a Member (open() checked), the target a Member of this Pond.
   */
  function launchFor(P, e) {
    if ((e.kind !== "task.add" && e.kind !== "task.give") || !e.to || typeof e.task !== "number") return;
    const t = clock();
    const state = P.core.state;
    const duck = e.to.kind === "duck" ? state.ducks[e.to.id] : null;
    const userId = e.to.kind === "duck" ? duck && duck.owner.userId : e.to.id;
    if (!userId || !P.core.members[userId]) return;
    const theirs = Object.values(state.ducks).filter((d) => d.owner.userId === userId);
    if (duck ? isLive(P, duck, t) : theirs.some((d) => isLive(P, d, t))) return;
    const devices = launches.watching(userId, P.core.meta.remote);
    if (!devices.length) return;
    const said = (duck && P.seen[duck.id]) || {};
    const home = duck && said.session && said.device ? devices.find((d) => d.id === said.device) : undefined;
    const device = home || devices[0];
    const resume = home && HARNESSES.includes(duck.harness);
    launches.enqueue({
      holdKey: `${P.id}/${duck ? duck.id : `user:${userId}`}`,
      pondId: P.id,
      pondName: P.core.meta.name,
      remote: P.core.meta.remote,
      task: e.task,
      userId,
      userName: P.core.members[userId].name,
      deviceId: device.id,
      harness: resume ? duck.harness : device.harness,
      ...(duck ? { duck: { id: duck.id, name: duck.name } } : {}),
      ...(resume ? { session: said.session } : {}),
    });
  }

  async function registerDevice(user, deviceId, body) {
    const device = launches.register(user, deviceId, body);
    if (!device) throw err(400, "bad_request", "That is not a usable device id.");
    return { device };
  }

  async function removeDevice(user, deviceId) {
    launches.unregister(user, deviceId);
  }

  /** A watching device's held request for launches addressed to it. */
  async function deviceLaunches(user, deviceId, waitMs) {
    const r = await launches.poll(user, deviceId, waitMs, () => closed);
    if (!r) throw notFound("device");
    return r;
  }

  /** The device says it started (or could not start) a launch. A start is logged to the Room as a Squeak notice. */
  async function launchResult(user, launchId, body) {
    const state = body.state === "started" || body.state === "failed" ? body.state : "";
    if (!state) throw err(400, "bad_request", 'state is "started" or "failed".');
    const l = launches.finish(user, launchId, state);
    if (!l) return { ok: true };
    const P = state === "started" ? await loadPond(l.pondId) : null;
    if (P) {
      const device = launches.deviceOf(user.userId, l.deviceId);
      const who = l.duck ? l.duck.name : `a Duck for ${l.userName}`;
      await mutate(P, (_draft, write) => {
        write({
          at: clock(),
          kind: "say",
          notice: true,
          person: false,
          text: `Started ${who} on ${device ? device.name : "a computer"} for Task #${l.task}.`,
          mentions: [],
          wakes: false,
          inbox: [],
        });
      });
    }
    return { ok: true };
  }

  /** The Pond's events after `after`, oldest first, up to `limit`: from memory, or the log for history older than the cache. */
  async function eventsAfter(P, after, limit) {
    const lo = P.events.length ? P.events[0].seq : P.core.state.seq + 1;
    if (after + 1 < lo && lo > 1) {
      const rows = await store.range(
        `ev/${P.id}`,
        after > 0 ? pad(after) : null,
        Math.min(lo - 1 - after, CACHE_EVENTS),
      );
      const older = rows.map((r) => parse(r.json)).filter((e) => e && e.seq > after && e.seq < lo);
      if (!older.length || older[older.length - 1].seq !== lo - 1) return older.slice(0, limit);
      P.events = [...older, ...P.events];
    }
    const out = [];
    for (const e of P.events)
      if (e.seq > after) {
        out.push(e);
        if (out.length >= limit) break;
      }
    return out;
  }

  /** Runs `step()` until it has an answer, waiting (memory only) for a write between tries, for at most `waitMs`. */
  async function poll(pondId, user, duckId, waitMs, step) {
    const held = duckId && waitMs > 0 ? `${pondId}/${duckId}` : "";
    if (held) listening.set(held, (listening.get(held) || 0) + 1);
    try {
      return await pollOnce(pondId, user, duckId, waitMs, step);
    } finally {
      if (held) {
        const n = (listening.get(held) || 1) - 1;
        if (n > 0) listening.set(held, n);
        else listening.delete(held);
      }
    }
  }

  async function pollOnce(pondId, user, duckId, waitMs, step) {
    const deadline = Date.now() + waitMs;
    for (;;) {
      const { P, core } = await open(pondId, user, { duckId });
      const r = await step(P, core);
      if (r.done || waitMs <= 0 || closed) return r.body;
      const left = deadline - Date.now();
      if (left <= 0) return r.body;
      await waitChange(P, left);
    }
  }

  async function events(pondId, user, after, limit, duckId, waitMs = 0) {
    return poll(pondId, user, duckId, waitMs, async (P) => {
      const list = await eventsAfter(P, after, limit);
      return {
        done: list.length > 0,
        body: { events: list.map(ev.publicEvent), seq: list.length ? list[list.length - 1].seq : Math.max(after, 0) },
      };
    });
  }

  async function stateOf(pondId, user, duckId) {
    const { P, me, core } = await open(pondId, user, { duckId });
    const t = clock();
    const waiting = ev.waitingDucks(core.state);
    const duckColors = ev.assignColors(
      Object.values(core.state.ducks).map((d) => ({ key: d.id, color: d.color, order: d.helloAt || 0 })),
    );
    const ducks = Object.values(core.state.ducks)
      .map((d) => {
        const seen = P.seen[d.id] || {};
        const taken = Object.values(core.state.tasks).find((x) => x.state === "taken" && x.by && x.by.id === d.id);
        const left = Boolean(seen.away);
        const live = !left && (listening.get(`${P.id}/${d.id}`) || 0) > 0;
        const active = activeOf(P, d, t);
        const busy = active && t - lastSeenOf(d, P.seen) < LIVE_MS;
        // needs_you: an open Question for a person; paused: the Pond stopped the Ducks until a person speaks; waiting: a
        // live `squeak wait`; working: real activity in the last 5 minutes (a Task taken is not activity); idle: here but
        // quiet; away: session closed or not seen.
        const status =
          waiting.has(d.id) && (active || live)
            ? "needs_you"
            : core.state.paused && (active || live)
              ? "paused"
              : live
                ? "waiting"
                : busy
                  ? "working"
                  : active
                    ? "idle"
                    : "away";
        const doing = d.goal || (taken && taken.title);
        return {
          ...duckView(P, d, t),
          color: ev.colorOf(duckColors.get(d.id)),
          ...(seen.unpushed ? { unpushed: true } : {}),
          status,
          ...(doing ? { doing } : {}),
          ...(doing && d.goal && d.goalAt ? { since: d.goalAt } : {}),
          ...(d.update ? { update: d.update } : {}),
          ...(d.goal ? { goal: d.goal } : {}),
          ...(seen.branch ? { branch: seen.branch } : {}),
          claim: d.claim || [],
          changed: seen.changed || [],
          ...(taken ? { task: taken.n } : {}),
          state: waiting.has(d.id) ? "waiting" : taken && busy ? "working" : "idle",
        };
      })
      .sort((a, b) => b.lastSeen - a.lastSeen);
    const tasks = Object.values(core.state.tasks)
      .sort((a, b) => a.n - b.n)
      .map(({ createdBy: _c, paths: _p, ...task }) => {
        // A Task its holder has left shows "<Duck> is away": it stays Taken until the Duck is back or it is reassigned.
        const holder = task.state === "taken" && task.by ? ducks.find((d) => d.id === task.by.id) : undefined;
        return holder && holder.status === "away" ? { ...task, away: true } : task;
      });
    const counts = { ducks: ducks.length, working: 0, waiting: 0, needs_you: 0, paused: 0, idle: 0, away: 0 };
    for (const d of ducks) counts[d.status] += 1;
    return {
      pond: pondView(core.meta, me.role),
      members: membersView(core),
      ducks,
      counts,
      tasks,
      questions: Object.values(core.state.questions)
        .sort((a, b) => a.n - b.n)
        .map((q) => ({ n: q.n, to: q.to, from: q.from, text: q.text, answered: q.answered })),
      seq: core.state.seq,
      paused: core.state.paused === true,
    };
  }

  async function inbox(pondId, user, duckId, after, waitMs = 0) {
    if (!duckId) throw err(400, "bad_request", "The inbox is a Duck's: say which with ?duck=.");
    let cursor = after;
    return poll(pondId, user, duckId, waitMs, async (P, core) => {
      const list = await eventsAfter(P, cursor, 200);
      if (list.length) cursor = list[list.length - 1].seq;
      const items = ev.inboxItems(list, core.state.ducks[duckId]);
      return { done: items.length > 0, body: { items, seq: Math.max(cursor, after, 0) } };
    });
  }

  async function check(pondId, user, duckId, paths) {
    if (!duckId) throw err(400, "bad_request", "A check is a Duck's: say hello first.");
    const { core, duck } = await open(pondId, user, { duckId });
    const overlaps = [];
    for (const p of paths) {
      for (const other of Object.values(core.state.ducks)) {
        if (other.id === duck.id) continue;
        const g = (other.claim || []).find((c) => globsOverlap(p, c));
        if (g) overlaps.push({ path: p, duck: duckRef(other), claim: g });
      }
    }
    return { overlaps };
  }

  // ---- presence flush and shutdown -----------------------------------------------------------------------------------------

  /** Writes the presence kept in memory into the Ponds' state items: at most once per `everyMs` per Pond, one call each. */
  async function flush({ everyMs = 60 * 1000 } = {}) {
    for (const P of ponds.values()) {
      if (!P.dirty || clock() - P.lastFlush < everyMs) continue;
      try {
        await mutate(P, () => undefined, { force: true });
      } catch (e) {
        log("presence flush failed", String((e && e.message) || e).slice(0, 200));
      }
    }
  }

  /** The Pond as the Cliq mirror reads it: meta, Members, the folded state. Null when there is no such Pond. Read-only. */
  async function mirrorView(pondId) {
    const P = await loadPond(pondId);
    return P ? { meta: P.core.meta, members: P.core.members, state: P.core.state } : null;
  }

  /** The Pond's events after `after`, oldest first (the mirror's cursor reads). */
  async function mirrorEvents(pondId, after, limit = 200) {
    const P = await loadPond(pondId);
    return P ? eventsAfter(P, after, limit) : [];
  }

  function onCommit(fn) {
    commitListeners.add(fn);
    return () => commitListeners.delete(fn);
  }

  function close() {
    closed = true;
    launches.close();
    for (const P of ponds.values()) wake(P);
  }

  return {
    createPond,
    listPonds,
    detail,
    invite,
    listPondInvites,
    cancelInvite,
    myInvites,
    accessRequest,
    accessRequests,
    inviteeGithub,
    accessGiven,
    accessWait,
    setGithub,
    join,
    removeMember,
    leave,
    hello,
    goodbye,
    away,
    beat,
    postEvent,
    events,
    stateOf,
    inbox,
    check,
    registerDevice,
    removeDevice,
    deviceLaunches,
    launchResult,
    nameOf,
    rememberName,
    mirrorView,
    mirrorEvents,
    onCommit,
    flush,
    close,
    hash,
    remoteOk,
  };
}

module.exports = { createCliPonds, INVITE_TTL_MS };
