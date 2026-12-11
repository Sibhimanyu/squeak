// The Cliq mirror of a Pond's Room, run by the backend (cli/docs/cliq.md, cli/docs/adr/0006-cliq-mirror.md). One module owns it:
//
//   binding doc   cliq/<pondId> / c   everything about one Pond's link: the bot, the sealed secrets, the channel, the
//                                     setup phase, the cursor into the Pond's event log, the delivery queue, what each
//                                     pasted handler last reported, the people and message ids heard. Loaded once, then
//                                     memory; every change is one save.
//   index doc     cliq/index / i      which Ponds have a binding, so a restart knows whom to catch up.
//
// The Room is the source of truth. Outbound: the reconciler turns the Pond's events after `cursor` into deliveries and moves the
// cursor in the same save; a lane then sends them one at a time, in order. A delivery is a durable state machine
// (queued, sending, accepted, sent | unknown | dead) with an idempotency key (`cmd`, derived from the delivery id), and an
// answer that is lost makes it `unknown`: Squeak never sends it again. Inbound: a Cliq message becomes a Room event first (as the
// person who said it, `via: "cliq"` so it is never mirrored back), by the same `postEvent` a browser uses, so an @mention wakes
// the same Ducks by the same rules (ADR 0002).
//
// No Zoho OAuth and no Cliq Connection anywhere: Squeak POSTs a signed command to the bot's Incoming Webhook (the bot's webhook
// token), and the pasted Deluge handlers answer with signed records POSTed to /cliq/in/<pondId> (cliq-handlers.js).
const crypto = require("node:crypto");
const { CliError, assignColors, colorOf, PALETTE } = require("./events");
const { createDocs } = require("./docs");
const { handlerBlocks, expectedVersions } = require("./cliq-handlers");
const { normEmail } = require("./ids");

const DEFAULT_HOST = "cliq.zoho.in";
const HOST_OK = /^cliq\.zoho\.[a-z]{2,3}(\.[a-z]{2})?$/;
const NAME_OK = /^[A-Za-z0-9_-]{1,60}$/;
const KEY_OK = /^[A-Za-z0-9._~:-]{8,400}$/;
const CHANNEL_OK = /^[A-Za-z0-9_-]{1,100}$/;
const MAX_PART = 3500;
const KEEP_DONE = 30;
const TOO_OLD_MS = 24 * 60 * 60 * 1000;
const RECORD_MAX_AGE_MS = 15 * 60 * 1000;
const SEEN_KEEP = 500;
const BATCH = 100;
const YELLOW = "ffc83d";
const SQUEAK_NAME = "Squeak";

const bad = (message) => new CliError(400, "bad_request", message);
const sha = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");

/** The Owner-only guard and reads, shared by every setup call. */
const notOwner = () => new CliError(403, "not_owner", "Only the Pond's Owner can connect Cliq.");

function createCliqMirror({ ponds, store, key, now, fetch: doFetch, publicBase, log = () => {}, tune = {} }) {
  const clock = () => (now ? now() : Date.now());
  const docs = createDocs(store);
  const send = doFetch || globalThis.fetch;
  const t = {
    postTimeoutMs: 10000,
    ackWaitMs: 20000,
    pingWaitMs: 12000,
    retryBaseMs: 30000,
    maxAttempts: 6,
    pingEveryMs: 60000,
    ...tune,
  };
  const bound = new Set();
  /** cmd id -> resolver of the wait for that command's ack. */
  const acks = new Map();
  let started = null;
  let closed = false;
  const timers = new Set();

  // ---- sealed secrets ------------------------------------------------------------------------------------------------

  const sealKey = () => crypto.createHash("sha256").update(`squeak-cli-cliq|${key}`).digest();
  const seal = (text) => {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv("aes-256-gcm", sealKey(), iv);
    const body = Buffer.concat([c.update(String(text), "utf8"), c.final()]);
    return [iv, c.getAuthTag(), body].map((b) => b.toString("base64url")).join(".");
  };
  const unseal = (sealed) => {
    try {
      const [iv, tag, body] = String(sealed)
        .split(".")
        .map((s) => Buffer.from(s, "base64url"));
      const d = crypto.createDecipheriv("aes-256-gcm", sealKey(), iv);
      d.setAuthTag(tag);
      return Buffer.concat([d.update(body), d.final()]).toString("utf8");
    } catch {
      return null;
    }
  };

  // ---- the binding ---------------------------------------------------------------------------------------------------

  const loadBinding = async (pondId) => {
    const b = await docs.get(`cliq/${pondId}`, "c");
    return b && !b.gone ? b : null;
  };
  const saveBinding = (pondId, b) => docs.save(`cliq/${pondId}`, "c", b);
  const saveIndex = () => docs.save("cliq/index", "i", { ponds: [...bound] });

  /** One read of the index after a start; Ponds whose delivery was in flight when the process stopped become `unknown`. */
  async function start() {
    if (started) return started;
    const run = (async () => {
      const idx = await docs.get("cliq/index", "i");
      for (const id of (idx && idx.ponds) || []) bound.add(id);
      for (const id of bound) {
        const b = await loadBinding(id);
        if (!b) continue;
        let changed = false;
        for (const d of b.queue) {
          if (d.state === "sending" || d.state === "accepted") {
            d.state = "unknown";
            changed = true;
          }
        }
        if (changed) await saveBinding(id, b);
        void reconcile(id);
      }
    })();
    started = run.catch((e) => {
      started = null;
      throw e;
    });
    return started;
  }

  // ---- what a person sees --------------------------------------------------------------------------------------------

  /** Why the mirror is not moving, or null. The handlers' versions are compared with the ones derived from their text. */
  function pausedReason(b) {
    if (!b.keyBot) return null;
    const want = expectedVersions();
    if (b.keyRefused) return "key_refused";
    if (b.heard.incoming && b.heard.incoming.v !== want.incoming) return "stale_incoming";
    if (b.heard.participation && b.heard.participation.v !== want.participation) return "stale_participation";
    return null;
  }

  const countOf = (b, state) => b.queue.filter((d) => d.state === state).length;

  function viewOf(b) {
    if (!b) return { connected: false, step: "bot", state: "not_connected" };
    const reason = b.phase === "live" || b.phase === "hi" ? pausedReason(b) : null;
    const state = b.phase === "live" ? (reason ? "paused" : "live") : "setting_up";
    return {
      connected: b.phase === "live" || b.phase === "hi",
      step: b.phase,
      state,
      ...(reason ? { reason } : {}),
      bot: b.bot,
      host: b.host,
      ...(b.channel ? { channel: b.channel } : {}),
      keySet: Boolean(b.key),
      handlersHeard: {
        incoming: b.heard.incoming ? b.heard.incoming.v === expectedVersions().incoming : null,
        participation: b.heard.participation ? b.heard.participation.v === expectedVersions().participation : null,
      },
      ...(b.phase === "hi" || b.test.out !== "pending" || b.test.in !== "pending"
        ? {
            test: {
              out: b.test.out,
              in: b.test.in,
              ...(b.test.error ? { error: b.test.error } : {}),
              ...(b.test.who ? { who: b.test.who } : {}),
            },
          }
        : {}),
      counts: {
        waiting: countOf(b, "queued") + countOf(b, "sending") + countOf(b, "accepted"),
        sent: countOf(b, "sent"),
        unsure: countOf(b, "unknown"),
        failed: countOf(b, "dead"),
        dropped: b.dropped.count,
      },
      ...(b.dropped.last ? { lastDropped: b.dropped.last } : {}),
    };
  }

  async function guard(pondId, user, { owner }) {
    const v = await ponds.mirrorView(pondId);
    if (!v) throw new CliError(404, "not_found", "There is no such pond.");
    const me = v.members[user.userId];
    if (!me) throw new CliError(403, "not_member", "You are not in this Pond.");
    if (owner && me.role !== "owner") throw notOwner();
    return v;
  }

  async function status(pondId, user) {
    await start().catch(() => undefined);
    const v = await guard(pondId, user, { owner: false });
    return { ...viewOf(await loadBinding(pondId)), owner: v.members[user.userId].role === "owner" };
  }

  /** The `cliq` field of GET /state: only a Pond that is linked to a channel shows it. */
  async function stateField(pondId) {
    await start().catch(() => undefined);
    if (!bound.has(pondId)) return {};
    const b = await loadBinding(pondId);
    if (!b || !b.channel || b.phase === "channel" || b.phase === "handlers") return {};
    const v = viewOf(b);
    return { cliq: { channel: b.channel, state: v.state, ...(v.reason ? { reason: v.reason } : {}) } };
  }

  // ---- setup ---------------------------------------------------------------------------------------------------------

  const newSecret = () => crypto.randomBytes(32).toString("base64url");
  const emptyBinding = (owner, bot, host) => ({
    v: 1,
    owner,
    bot,
    host,
    secret: seal(newSecret()),
    key: null,
    keyBot: false,
    keyRefused: false,
    channel: null,
    phase: "handlers",
    cursor: 0,
    queue: [],
    heard: {},
    test: { out: "pending", in: "pending" },
    people: {},
    seen: [],
    dropped: { count: 0 },
    seq: 0,
  });
  const secretOf = (b) => unseal(b.secret);
  const ingestUrl = (pondId) => `${publicBase()}/cliq/in/${pondId}`;

  /** Step 1 done: the bot's unique name. Makes the signing secret and answers with the two handlers to paste. */
  async function setBot(pondId, user, body) {
    await start();
    await guard(pondId, user, { owner: true });
    const bot = String(body.bot || "").trim();
    if (!NAME_OK.test(bot)) throw bad("A bot's unique name is letters, digits, dash and underscore only.");
    const host = String(body.host || DEFAULT_HOST)
      .trim()
      .toLowerCase();
    if (!HOST_OK.test(host)) throw bad("That is not a Zoho Cliq address (it looks like cliq.zoho.in).");
    if (!publicBase()) throw new CliError(503, "not_configured", "Squeak's address is not set, so Cliq can't call it.");
    let b = await loadBinding(pondId);
    if (!b) {
      b = emptyBinding(user.userId, bot, host);
      bound.add(pondId);
      await saveIndex();
    } else {
      b.bot = bot;
      b.host = host;
      // A new bot or data centre is a new key; the pasted code names the bot, so it has to be pasted again.
      b.key = null;
      b.keyBot = false;
      b.keyRefused = false;
      b.heard = {};
      if (b.phase !== "live") b.phase = "handlers";
    }
    await saveBinding(pondId, b);
    return { ...viewOf(b), handlers: handlerBlocks({ secret: secretOf(b), ingest: ingestUrl(pondId), bot }) };
  }

  /** The handlers again (a re-paste after a change), for the Owner. */
  async function handlers(pondId, user) {
    await start();
    await guard(pondId, user, { owner: true });
    const b = await loadBinding(pondId);
    if (!b) throw new CliError(409, "not_connected", "Cliq is not being set up for this Pond.");
    return { ...viewOf(b), handlers: handlerBlocks({ secret: secretOf(b), ingest: ingestUrl(pondId), bot: b.bot }) };
  }

  /** A bare token, or the whole webhook URL (then the bot and the data centre come out of it). */
  function parseKey(raw) {
    const text = String(raw || "").trim();
    if (/^https?:\/\//i.test(text)) {
      let u;
      try {
        u = new URL(text);
      } catch {
        throw bad("That is not a webhook token or URL.");
      }
      const key = u.searchParams.get("zapikey") || "";
      const m = /\/bots\/([^/]+)/.exec(u.pathname);
      return { key, bot: m ? decodeURIComponent(m[1]) : "", host: u.hostname.toLowerCase() };
    }
    return { key: text, bot: "", host: "" };
  }

  /** Step 3: the bot's token. Stored sealed, never returned. A signed ping proves the token, the handler and the secret together. */
  async function setKey(pondId, user, body) {
    await start();
    await guard(pondId, user, { owner: true });
    const b = await loadBinding(pondId);
    if (!b) throw new CliError(409, "not_connected", "Start with the bot: run `squeak cliq connect`.");
    // No key in the call: test the one already stored (after the handler was pasted again).
    if (body.key === undefined || body.key === "") {
      if (!b.key) throw bad("Give the bot's webhook token.");
    } else {
      const parsed = parseKey(body.key);
      if (parsed.bot && parsed.bot !== b.bot) throw bad(`That token is for the bot "${parsed.bot}", not "${b.bot}".`);
      if (parsed.host && parsed.host !== b.host && HOST_OK.test(parsed.host)) b.host = parsed.host;
      if (!KEY_OK.test(parsed.key)) throw bad("That does not look like a webhook token.");
      b.key = seal(parsed.key);
      b.keyBot = true;
      b.keyRefused = false;
    }
    await saveBinding(pondId, b);
    const ping = await pingNow(pondId, b);
    if (ping === "ok") resume(pondId);
    return { ...viewOf(b), ping };
  }

  /** Sends one signed ping and waits for the handler's ack: "ok", "stale", "no_answer" or "refused". */
  async function pingNow(pondId, b) {
    const cmd = `ping.${crypto.randomBytes(6).toString("hex")}`;
    const waited = waitAck(cmd, t.pingWaitMs);
    const r = await post(b, { op: "ping", id: cmd });
    if (r.kind === "refused") {
      b.keyRefused = true;
      waited.cancel();
      await saveBinding(pondId, b);
      return "refused";
    }
    if (r.kind !== "accepted") {
      waited.cancel();
      return r.kind === "unreachable" ? "unreachable" : "no_answer";
    }
    const heard = await waited;
    if (!heard) return "no_answer";
    if (pausedReason(b) === "stale_incoming") return "stale";
    if (b.phase === "handlers") {
      b.phase = "channel";
      await saveBinding(pondId, b);
    }
    return "ok";
  }

  /** Step 4: link a channel the person made. Posts the test line; the Room's history before now is not copied. */
  async function setChannel(pondId, user, body) {
    await start();
    const v = await guard(pondId, user, { owner: true });
    const b = await loadBinding(pondId);
    if (!b || b.phase === "handlers") {
      throw new CliError(409, "not_ready", "The bot's token has to work first: run `squeak cliq connect`.");
    }
    const channel = String(body.channel || "")
      .trim()
      .replace(/^#/, "");
    if (!CHANNEL_OK.test(channel)) throw bad("A channel's unique name is letters, digits, dash and underscore only.");
    b.channel = channel;
    b.phase = "hi";
    b.cursor = v.state.seq;
    b.test = { out: "pending", in: "pending" };
    b.queue = b.queue.filter((d) => d.state === "sent" || d.state === "dead" || d.state === "unknown");
    enqueue(b, {
      id: `test.${++b.seq}`,
      kind: "test",
      text: `Squeak is connected to the Pond ${v.meta.name}. Say hi in this channel to finish setting up.`,
      name: SQUEAK_NAME,
      image: avatarUrl(YELLOW),
    });
    await saveBinding(pondId, b);
    void lane(pondId);
    return viewOf(b);
  }

  /** Waits (memory only) until the hi round trip has an answer or `ms` passes, then answers with the view. */
  async function check(pondId, user, ms) {
    await start();
    await guard(pondId, user, { owner: true });
    const deadline = Date.now() + Math.max(0, ms);
    for (;;) {
      const b = await loadBinding(pondId);
      if (!b || b.phase !== "hi") return viewOf(b);
      const done = (b.test.out !== "pending" && b.test.in !== "pending") || b.test.out === "fail" || pausedReason(b);
      if (done || Date.now() >= deadline || closed) return viewOf(b);
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  async function disconnect(pondId, user) {
    await start();
    await guard(pondId, user, { owner: true });
    const b = await loadBinding(pondId);
    if (!b) return viewOf(null);
    for (const d of b.queue) acks.delete(d.cmd);
    bound.delete(pondId);
    await saveIndex();
    await saveBinding(pondId, { gone: true });
    return viewOf(null);
  }

  // ---- outbound: the reconciler and the lane -------------------------------------------------------------------------

  const avatarUrl = (hex) => `${publicBase()}/cliq/duck/${hex}.png`;
  const hexOf = (c) => c.slice(1).toLowerCase();

  function enqueue(b, d) {
    b.queue.push({ state: "queued", attempts: 0, at: clock(), ...d, cmd: cmdFor(b, d.id) });
  }
  /** The idempotency key of a delivery: the same every attempt, never reused for another delivery. */
  const cmdFor = (b, id) =>
    crypto
      .createHmac("sha256", secretOf(b) || "")
      .update(`cmd|${id}`)
      .digest("hex")
      .slice(0, 24);

  const split = (text) => {
    const out = [];
    let rest = String(text);
    while (rest.length > MAX_PART) {
      let cut = rest.lastIndexOf("\n\n", MAX_PART);
      if (cut < MAX_PART / 2) cut = rest.lastIndexOf("\n", MAX_PART);
      if (cut < MAX_PART / 2) cut = rest.lastIndexOf(" ", MAX_PART);
      if (cut < MAX_PART / 2) cut = MAX_PART;
      out.push(rest.slice(0, cut).trimEnd());
      rest = rest.slice(cut).trimStart();
    }
    if (rest) out.push(rest);
    return out;
  };

  /** Who a Pond event speaks as: the Duck (its own name and colour), or the person. */
  function speaker(ev, view) {
    const colors = assignColors(
      Object.values(view.state.ducks).map((d) => ({ key: d.id, color: d.color, order: d.helloAt || 0 })),
    );
    const people = assignColors(
      Object.values(view.members).map((m) => ({ key: m.userId, color: m.color, order: m.at || 0 })),
    );
    const pick = (map, id) => {
      const i = map.get(id);
      return colorOf(Number.isInteger(i) ? i : parseInt(sha(id).slice(0, 4), 16) % PALETTE.length).c;
    };
    if (ev.member && (ev.person || !ev.duck))
      return { name: ev.member.name, hex: hexOf(pick(people, ev.member.userId)) };
    if (ev.duck && ev.person && ev.duck.owner && ev.duck.owner.userId)
      return { name: ev.duck.owner.name || ev.duck.name, hex: hexOf(pick(people, ev.duck.owner.userId)) };
    if (ev.duck) return { name: ev.duck.name, hex: hexOf(pick(colors, ev.duck.id)) };
    return { name: SQUEAK_NAME, hex: YELLOW };
  }

  const MILESTONE = { "pr.opened": "Pull request opened", "pr.merged": "Pull request merged", note: "Note" };

  /** The Cliq text of an event, or null when the Room's event has no counterpart (see cli/docs/cliq.md, the parity matrix). */
  function textOf(ev, view) {
    const task = (n) => view.state.tasks[String(n)];
    const titleOf = (n) => (task(n) ? task(n).title : "");
    switch (ev.kind) {
      case "say":
        if (ev.via === "cliq" || ev.auto || ev.notice) return null;
        return ev.text;
      case "ask":
        return `Question q${ev.question} for ${ev.to.name}: ${ev.text}\nAnswer here with: q${ev.question} <your answer>`;
      case "answer":
        return ev.via === "cliq"
          ? { as: "squeak", text: `Recorded the answer to q${ev.question}.` }
          : `${speaker(ev, view).name} answered q${ev.question}: ${ev.text}`;
      case "task.add":
        return `Task #${ev.task} added: ${ev.title}${ev.to ? ` (for ${ev.to.name})` : " (open)"}`;
      case "task.give":
        return `Task #${ev.task} given to ${ev.to.name}.`;
      case "task.take":
        return `Task #${ev.task} taken: ${titleOf(ev.task)}`;
      case "task.block":
        return `Task #${ev.task} blocked: ${ev.reason}`;
      case "task.done":
        return [
          `Task #${ev.task} done: ${titleOf(ev.task)}`,
          ev.summary,
          ev.pr ? `PR: ${ev.pr}` : ev.branch ? `Branch: ${ev.branch}` : "",
        ]
          .filter(Boolean)
          .join("\n");
      case "milestone":
        return `${MILESTONE[ev.what] || "Note"}: ${ev.text}${ev.pr ? ` ${ev.pr}` : ""}`;
      case "paused":
        return {
          as: "squeak",
          text: "The Ducks are paused: they wait until a person says something in the Room or here.",
        };
      default:
        return null;
    }
  }

  /** The single reconciler: the Pond's events after the cursor become deliveries, and the cursor moves in the same save. */
  const reconciling = new Set();
  async function reconcile(pondId) {
    if (closed || reconciling.has(pondId)) return;
    reconciling.add(pondId);
    try {
      const b = await loadBinding(pondId);
      if (!b || b.phase !== "live") return;
      const view = await ponds.mirrorView(pondId);
      if (!view) return;
      for (;;) {
        if (view.state.seq <= b.cursor) break;
        const events = await ponds.mirrorEvents(pondId, b.cursor, BATCH);
        if (!events.length) break;
        for (const ev of events) {
          const out = textOf(ev, view);
          if (out !== null && out !== undefined) {
            const squeak = typeof out === "object";
            const who = squeak ? { name: SQUEAK_NAME, hex: YELLOW } : speaker(ev, view);
            split(squeak ? out.text : out).forEach((text, i) =>
              enqueue(b, {
                id: `${ev.seq}.${i + 1}`,
                seq: ev.seq,
                kind: ev.kind,
                text,
                name: who.name,
                image: avatarUrl(who.hex),
              }),
            );
          }
          b.cursor = ev.seq;
        }
        await saveBinding(pondId, b);
      }
      void lane(pondId);
    } catch (e) {
      log("cliq reconcile failed", String((e && e.message) || e).slice(0, 200));
    } finally {
      reconciling.delete(pondId);
    }
  }

  const prune = (b) => {
    const done = b.queue.filter((d) => d.state === "sent" || d.state === "dead");
    const drop = new Set(done.slice(0, Math.max(0, done.length - KEEP_DONE)).map((d) => d.id));
    const old = clock() - 7 * 24 * 60 * 60 * 1000;
    for (const d of b.queue) if (d.state === "unknown" && d.at < old) drop.add(d.id);
    if (drop.size) b.queue = b.queue.filter((d) => !drop.has(d.id));
  };

  const sendable = (b) => b.phase === "hi" || b.phase === "live";

  /** The Pond's single sender: delivery by delivery, in order, one in flight. */
  const lanes = new Set();
  async function lane(pondId) {
    if (closed || lanes.has(pondId)) return;
    lanes.add(pondId);
    try {
      for (;;) {
        const b = await loadBinding(pondId);
        if (!b || !sendable(b) || pausedReason(b)) return;
        const head = b.queue.find((d) => d.state === "queued");
        if (!head) return;
        if (head.nextAt && head.nextAt > clock()) {
          retryLater(pondId, head.nextAt - clock());
          return;
        }
        await deliver(pondId, b, head);
      }
    } catch (e) {
      log("cliq lane failed", String((e && e.message) || e).slice(0, 200));
    } finally {
      lanes.delete(pondId);
    }
  }

  function retryLater(pondId, ms) {
    const timer = setTimeout(
      () => {
        timers.delete(timer);
        void lane(pondId);
      },
      Math.max(50, ms),
    );
    timer.unref?.();
    timers.add(timer);
  }

  const backoff = (n) => Math.min(30 * 60 * 1000, t.retryBaseMs * 2 ** (n - 1));

  async function deliver(pondId, b, d) {
    if (clock() - d.at > TOO_OLD_MS)
      return settle(pondId, b, d, "dead", "Too old to post (the mirror was paused for a day).");
    d.state = "sending";
    d.attempts += 1;
    await saveBinding(pondId, b);
    const waited = waitAck(d.cmd, t.ackWaitMs);
    const r = await post(b, {
      op: "post",
      id: d.cmd,
      channel: b.channel,
      text: d.text,
      name: d.name,
      ...(d.image ? { image: d.image } : {}),
    });
    if (r.kind === "refused") {
      // The token or bot is wrong: nothing was sent and nothing is lost. The delivery waits for a new key.
      waited.cancel();
      d.state = "queued";
      d.attempts -= 1;
      b.keyRefused = true;
      return void (await saveBinding(pondId, b));
    }
    if (r.kind === "retry") {
      waited.cancel();
      if (d.attempts >= t.maxAttempts) return settle(pondId, b, d, "dead", "Cliq could not be reached.");
      d.state = "queued";
      d.nextAt = clock() + (r.afterMs ?? backoff(d.attempts));
      return void (await saveBinding(pondId, b));
    }
    if (r.kind === "dead") {
      waited.cancel();
      return settle(pondId, b, d, "dead", r.error);
    }
    if (r.kind === "unknown") {
      // The answer was lost: the post may be in Cliq. It is never sent again.
      waited.cancel();
      return settle(pondId, b, d, "unknown", r.error);
    }
    if (d.state === "sending") d.state = "accepted";
    const heard = await waited;
    if (!heard && (d.state === "accepted" || d.state === "sending"))
      return settle(pondId, b, d, "unknown", "Cliq did not confirm the post.");
  }

  async function settle(pondId, b, d, state, error) {
    d.state = state;
    if (error) d.error = error;
    else delete d.error;
    if (d.kind === "test") {
      b.test.out = state === "sent" ? "pass" : state === "dead" ? "fail" : "pending";
      if (error) b.test.error = error;
      if (state === "unknown") b.test.error = "Cliq did not confirm the test post.";
      promote(b);
    }
    prune(b);
    await saveBinding(pondId, b);
  }

  /** The hi round trip is done when both directions passed: then the Room starts flowing and the missed events are caught up. */
  function promote(b) {
    if (b.phase === "hi" && b.test.out === "pass" && b.test.in === "pass") b.phase = "live";
  }

  /** The signed command to the bot's Incoming Webhook. Classifies what happened; only a lost answer is `unknown`. */
  async function post(b, cmd) {
    const secret = secretOf(b);
    const token = b.key && unseal(b.key);
    if (!secret || !token) return { kind: "refused" };
    const box = JSON.stringify({ ...cmd, at: clock() });
    const sig = crypto.createHmac("sha256", secret).update(box).digest("hex");
    const url = `https://${b.host}/api/v2/bots/${encodeURIComponent(b.bot)}/incoming?zapikey=${encodeURIComponent(token)}`;
    let res;
    try {
      res = await send(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ box, sig }),
        signal: AbortSignal.timeout(t.postTimeoutMs),
      });
    } catch (e) {
      const code = String((e && e.cause && e.cause.code) || (e && e.code) || "");
      if (/^(ECONNREFUSED|ENOTFOUND|EAI_AGAIN)$/.test(code)) return { kind: "retry" };
      return { kind: "unknown", error: "Cliq did not answer in time." };
    }
    const status = res.status;
    if (status >= 200 && status < 300) return { kind: "accepted" };
    if (status === 401 || status === 403 || status === 404) return { kind: "refused" };
    if (status === 429) {
      const wait = Number(res.headers && res.headers.get && res.headers.get("retry-after"));
      return { kind: "retry", afterMs: Number.isFinite(wait) && wait > 0 ? wait * 1000 : undefined };
    }
    if (status >= 500) return { kind: "unknown", error: `Cliq answered ${status}.` };
    return { kind: "dead", error: `Cliq answered ${status}.` };
  }

  /** Resolves true when the ack for `cmd` arrives, false after `ms`. */
  function waitAck(cmd, ms) {
    let end = () => undefined;
    const promise = new Promise((resolve) => {
      const timer = setTimeout(() => end(false), ms);
      timer.unref?.();
      timers.add(timer);
      end = (heard) => {
        clearTimeout(timer);
        timers.delete(timer);
        acks.delete(cmd);
        resolve(heard);
      };
      acks.set(cmd, () => end(true));
    });
    promise.cancel = () => end(false);
    return promise;
  }

  // ---- inbound -------------------------------------------------------------------------------------------------------

  const verify = (secret, box, sig) => {
    const want = crypto.createHmac("sha256", secret).update(box).digest();
    const got = Buffer.from(String(sig || ""), "hex");
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  };

  const heardFrom = (b, piece, v) => {
    const was = pausedReason(b);
    b.heard[piece] = { v: String(v || "unversioned"), at: clock() };
    return { was, now: pausedReason(b) };
  };

  const drop = (b, reason, who) => {
    b.dropped.count += 1;
    b.dropped.last = { reason, at: clock(), ...(who ? { who } : {}) };
  };

  /** One signed record from a pasted handler. Returns the HTTP answer. */
  async function ingest(pondId, raw) {
    await start();
    const b = await loadBinding(pondId);
    const secret = b && secretOf(b);
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      body = null;
    }
    if (!secret || !body || typeof body.box !== "string" || !verify(secret, body.box, body.sig)) {
      return { status: 401, body: { error: "not_signed", message: "Not allowed." } };
    }
    let rec;
    try {
      rec = JSON.parse(body.box);
    } catch {
      return { status: 200, body: { ok: true, ignored: "unreadable" } };
    }
    const age = clock() - Number(rec.sentat || 0);
    if (!(age < RECORD_MAX_AGE_MS && age > -RECORD_MAX_AGE_MS))
      return { status: 200, body: { ok: true, ignored: "old" } };
    if (rec.kind === "ack") return await onAck(pondId, b, rec);
    if (rec.kind === "msg") return await onMessage(pondId, b, rec);
    return { status: 200, body: { ok: true, ignored: "kind" } };
  }

  async function onAck(pondId, b, rec) {
    const { was, now: nowReason } = heardFrom(b, "incoming", rec.v);
    const before = b.phase;
    const d = b.queue.find((x) => x.cmd === rec.cmdid);
    if (d && (d.state === "accepted" || d.state === "unknown" || d.state === "sending")) {
      const wait = acks.get(d.cmd);
      if (rec.ok === true) await settle(pondId, b, d, "sent");
      else await settle(pondId, b, d, "dead", String(rec.error || "Cliq refused the post").slice(0, 200));
      if (wait) wait();
    } else await saveBinding(pondId, b);
    const waitPing = acks.get(String(rec.cmdid));
    if (waitPing) waitPing();
    if ((was && !nowReason) || (before !== b.phase && b.phase === "live")) resume(pondId);
    return { status: 200, body: { ok: true } };
  }

  const resume = (pondId) => {
    void reconcile(pondId).then(() => lane(pondId));
  };

  const COLON = /^\s*(?:answer\s+)?q(\d+)\s*[:,-]?\s+([\s\S]+)$/i;

  function appUserOf(b, view, rec) {
    const linked = b.people[rec.userid];
    if (linked && view.members[linked]) return view.members[linked];
    const email = normEmail(rec.email || "");
    if (!email) return null;
    return Object.values(view.members).find((m) => normEmail(m.email || "") === email) || null;
  }

  async function onMessage(pondId, b, rec) {
    const { was, now: nowReason } = heardFrom(b, "participation", rec.v);
    if (nowReason) {
      drop(b, "The Cliq handler is out of date: paste it again.", rec.name);
      await saveBinding(pondId, b);
      return { status: 200, body: { ok: true, ignored: "stale" } };
    }
    if (was) resume(pondId);
    if (!b.channel || String(rec.channel || "").toLowerCase() !== b.channel.toLowerCase() || !sendable(b)) {
      await saveBinding(pondId, b);
      return { status: 200, body: { ok: true, ignored: "channel" } };
    }
    const id = String(rec.msgid || "");
    if (id && b.seen.includes(id)) return { status: 200, body: { ok: true, ignored: "seen" } };
    if (id) {
      b.seen.push(id);
      if (b.seen.length > SEEN_KEEP) b.seen.splice(0, b.seen.length - SEEN_KEEP);
    }
    const view = await ponds.mirrorView(pondId);
    const text = String(rec.text || "")
      .replace(/\{@[^}]*\}/g, "")
      .trim();

    if (b.phase === "hi") {
      if (/\bhi\b/i.test(text)) {
        const owner = view && view.members[b.owner];
        if (owner) b.people[rec.userid] = owner.userId;
        b.test.in = "pass";
        b.test.who = String(rec.name || "").slice(0, 80);
        promote(b);
        if (b.phase === "live") resume(pondId);
      }
      await saveBinding(pondId, b);
      return { status: 200, body: { ok: true } };
    }
    if (!view || !text) return await keep(pondId, b);
    const person = appUserOf(b, view, rec);
    if (!person) {
      drop(b, "Not a Member of this Pond (their Cliq email matches no Member).", rec.name);
      return await keep(pondId, b);
    }
    const user = { userId: person.userId, email: person.email, name: person.name };
    let event;
    const m = COLON.exec(text);
    const lone = /^answer\s+([\s\S]+)$/i.exec(text);
    if (m) event = { kind: "answer", question: Number(m[1]), text: m[2].trim() };
    else if (lone) {
      const open = Object.values(view.state.questions).filter((q) => !q.answered && q.to.userId === user.userId);
      event = open.length === 1 ? { kind: "answer", question: open[0].n, text: lone[1].trim() } : { kind: "say", text };
    } else event = { kind: "say", text };
    if (rec.cut === true && event.text) event.text = `${event.text} … (cut in Cliq)`;
    await saveBinding(pondId, b);
    try {
      await ponds.postEvent(pondId, user, undefined, event, true, "cliq");
    } catch (e) {
      if (e instanceof CliError) {
        // The Room refused it (an answer to someone else's question, an answered one): say why, in Cliq, once.
        const b2 = await loadBinding(pondId);
        if (b2 && b2.phase === "live") {
          enqueue(b2, {
            id: `note.${++b2.seq}`,
            kind: "note",
            text: `Could not record that for ${person.name}: ${e.message}`,
            name: SQUEAK_NAME,
            image: avatarUrl(YELLOW),
          });
          await saveBinding(pondId, b2);
          void lane(pondId);
        }
        return { status: 200, body: { ok: true, refused: e.code } };
      }
      // A busy store: forget the id so Cliq's own retry (or the next message) is not taken for a replay.
      b.seen = b.seen.filter((x) => x !== id);
      await saveBinding(pondId, b);
      throw e;
    }
    return { status: 200, body: { ok: true } };
  }

  const keep = async (pondId, b) => {
    await saveBinding(pondId, b);
    return { status: 200, body: { ok: true } };
  };

  // ---- cues ----------------------------------------------------------------------------------------------------------

  ponds.onCommit((pondId) => {
    if (bound.has(pondId)) void reconcile(pondId);
  });

  /** The minute-ish tick: a catch-up for every linked Pond, due retries, and a ping while an out-of-date handler is paused. */
  async function tick() {
    if (closed) return;
    await start();
    for (const pondId of [...bound]) {
      const b = await loadBinding(pondId);
      if (!b) continue;
      void reconcile(pondId);
      void lane(pondId);
      if (pausedReason(b) === "stale_incoming" && clock() - (b.pingAt || 0) >= t.pingEveryMs) {
        b.pingAt = clock();
        await saveBinding(pondId, b);
        void pingNow(pondId, b).then(
          () => resume(pondId),
          () => undefined,
        );
      }
    }
  }

  function close() {
    closed = true;
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    for (const done of [...acks.values()]) done();
  }

  return { status, stateField, setBot, handlers, setKey, setChannel, check, disconnect, ingest, tick, close, start };
}

module.exports = { createCliqMirror };
