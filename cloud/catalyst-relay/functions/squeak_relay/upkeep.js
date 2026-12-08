// Scheduled upkeep (ADR 0012, "What moves" 4; issue #841): the keyless clean-up the relay used to do only when someone called it.
// squeak_upkeep (a Catalyst Cron function) builds the same modules the relay uses and calls `runUpkeep`. Nothing here reads
// sealed content: it looks at row ages, sizes, seqs and partition names only, never at a document's sealed body.
//
// Every job is bounded (rows or Ponds per run, and a time budget) and idempotent (a second run finds nothing to do). A job that
// has more to walk than its bound keeps its place in `upkeep/<job>` (a cursor: the last id done) and the next run goes on from
// there; walking to the end clears the cursor.
const {
  UPKEEP_PK,
  IDEMPOTENCY_PK,
  DEVREQ_RATE_PK,
  PONDDEV_RATE_PK,
  AVATAR_RATE_PK,
  INVITE_MAIL_PK,
  ZOHO_PK,
  MACLINKS_PK,
  CLIQ_NONCES_PK,
  CLIQ_PENDING_PK,
  kindPk,
} = require("./relay-keys");
const { createFeed } = require("./feed");

const DAY_MS = 24 * 60 * 60 * 1000;
/** Idempotency rows live 24 h (handler.js `once`). */
const IDEM_TTL_MS = DAY_MS;
/** Rate-counter rows: their longest window is a day (invite mail), so a row two days old can never still count. */
const RATE_STALE_MS = 2 * DAY_MS;
/** One-time Zoho photo consent rows live 10 minutes (handler.js ZOHO_TTL_MS); swept after a day. */
const ZOHO_STALE_MS = DAY_MS;
/** Device requests live 10 minutes (handler.js REQUEST_TTL_MS) and are dropped on read past that; the schedule drops what nobody read after a day. */
const DEVREQ_STALE_MS = DAY_MS;

/**
 * Own-channel feed rows (metadata only, `doc: null`) are kept this long. A Mac's live turn rewrites its document every few
 * seconds, each rewrite adds a row, so they would grow without bound. A client that is behind by more than this is told
 * `reset: true` by /changes (feed.js) and re-reads its documents.
 */
const CHANNEL_FEED_RETENTION_MS = DAY_MS;

const LIMITS = {
  /** Own-channel feed rows deleted per Mac per run (the next run goes on). */
  feedDelete: 200,
  /** Rows scanned / deleted per short-lived-row partition per run. */
  rowScan: 200,
  rowDelete: 100,
  /** Invite rows acted on per run. */
  invites: 200,
  /** Ponds (blob sweep, Room measure, pond devreqs) and Macs (devreqs) walked per run. */
  ponds: 20,
  macs: 50,
  /** Stop starting new work after this long (the function's limit is 15 minutes). */
  budgetMs: 10 * 60 * 1000,
};

const parse = (json) => {
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
};
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

async function readCursor(store, job) {
  const raw = await store.get(UPKEEP_PK, job);
  const c = raw ? parse(raw) : null;
  return c && typeof c.after === "string" ? c.after : null;
}
const writeCursor = (store, job, after) =>
  after === null ? store.del(UPKEEP_PK, job) : store.put(UPKEEP_PK, job, JSON.stringify({ after }));

/**
 * Deletes up to `limit.rowDelete` rows of `pk` that `stale(parsedRow, now)` calls stale, looking at up to `limit.rowScan` rows from
 * the job's cursor. Needs the store's bounded `range`; a store without it does nothing.
 */
async function sweepRows(store, job, pk, stale, { now, limit }) {
  if (typeof store.range !== "function") return { scanned: 0, deleted: 0 };
  const after = await readCursor(store, job);
  const rows = await store.range(pk, after, limit.rowScan);
  let deleted = 0;
  let last = after;
  let stopped = false;
  for (const r of rows) {
    if (deleted >= limit.rowDelete) {
      stopped = true;
      break;
    }
    last = r.doc;
    if (!stale(parse(r.json), now)) continue;
    await store.del(pk, r.doc);
    deleted++;
  }
  // Reached the end of the partition: start over next time. Stopped at a bound: carry on from here.
  await writeCursor(store, job, !stopped && rows.length < limit.rowScan ? null : last);
  return { scanned: rows.length, deleted };
}

const olderThan = (field, ageMs) => (row, now) => {
  const at = row ? num(row[field]) : null;
  return at === null || at + ageMs <= now;
};

/** Slices of ids: `ids(after, n)` gives the next ids; the cursor moves to the last one done and clears at the end. */
async function eachSlice(store, job, ids, size, work, expired) {
  const after = await readCursor(store, job);
  const batch = await ids(after, size);
  let done = 0;
  for (const id of batch) {
    if (expired()) break;
    await work(id);
    done++;
  }
  let next;
  if (done < batch.length)
    next = done === 0 ? after : batch[done - 1]; // the time budget ended the slice
  else next = batch.length < size ? null : batch[batch.length - 1]; // a short slice is the end: start over
  await writeCursor(store, job, next);
  return done;
}

/** Drops the device requests and results of `channel` (a Mac id or a Pond id) past DEVREQ_STALE_MS (or with no age). */
async function sweepDevreqs(store, channel, now) {
  let dropped = 0;
  for (const kind of ["devreqs", "devresults"]) {
    const pk = kindPk(channel, kind);
    for (const r of await store.list(pk)) {
      const d = parse(r.json);
      const at = d ? num(d.at) : null;
      if (at !== null && at + DEVREQ_STALE_MS > now) continue;
      await store.del(pk, r.doc);
      dropped++;
    }
  }
  return dropped;
}

/**
 * `runUpkeep({ store, people, blobs?, roomCloud?, now?, limits?, job? })`: `job` "hourly" runs the light jobs (invites,
 * short-lived rows); "daily" (or none) runs everything. Returns what each job did: { jobs: { name: {..counts} }, errors: [name] }.
 * A job that throws is reported and does not stop the others.
 */
async function runUpkeep({
  store,
  people,
  blobs = null,
  roomCloud = null,
  now = Date.now,
  limits = {},
  job = "daily",
}) {
  const limit = { ...LIMITS, ...limits };
  const start = now();
  const expired = () => now() - start >= limit.budgetMs;
  const out = { jobs: {}, errors: [] };
  const run = async (name, fn) => {
    if (expired()) {
      out.jobs[name] = { skipped: "budget" };
      return;
    }
    try {
      out.jobs[name] = await fn();
    } catch {
      out.errors.push(name);
    }
  };
  const rows = (name, pk, stale) => run(name, () => sweepRows(store, name, pk, stale, { now: now(), limit }));

  // Light: no per-Pond walk.
  await run("invites", () => people.sweepInvites(limit.invites));
  await rows("idem", IDEMPOTENCY_PK, olderThan("at", IDEM_TTL_MS));
  await rows("rate-devreq", DEVREQ_RATE_PK, olderThan("since", RATE_STALE_MS));
  await rows("rate-ponddev", PONDDEV_RATE_PK, olderThan("since", RATE_STALE_MS));
  await rows("rate-avatar", AVATAR_RATE_PK, olderThan("since", RATE_STALE_MS));
  await rows("rate-invite-mail", INVITE_MAIL_PK, olderThan("since", RATE_STALE_MS));
  await rows("zoho-photo", ZOHO_PK, olderThan("at", ZOHO_STALE_MS));
  // Connect Squeak tickets (and their single-use marks) and links waiting for a Yes: each row names its own expiry.
  await rows("cliq-link-nonces", CLIQ_NONCES_PK, olderThan("exp", 0));
  await rows("cliq-links-pending", CLIQ_PENDING_PK, olderThan("exp", 0));
  if (job === "hourly") return out;

  // Heavy: slices of Ponds and Macs, a cursor each.
  await run("ponds", async () => {
    const sum = { blobBytesFreed: 0, roomRemoved: 0, devreqsDropped: 0, walked: 0 };
    sum.walked = await eachSlice(
      store,
      "ponds",
      (after, n) => people.pondIdsAfter(after, n),
      limit.ponds,
      async (pondId) => {
        if (blobs && blobs.enabled) sum.blobBytesFreed += await blobs.sweep(pondId);
        if (roomCloud) sum.roomRemoved += ((await roomCloud.sweep(pondId)) || {}).removed || 0;
        sum.devreqsDropped += await sweepDevreqs(store, pondId, now());
      },
      expired,
    );
    return sum;
  });
  await run("macs", async () => {
    const sum = { devreqsDropped: 0, feedRowsPruned: 0, walked: 0 };
    const feed = createFeed(store);
    sum.walked = await eachSlice(
      store,
      "macs",
      async (after, n) =>
        typeof store.range === "function" ? (await store.range(MACLINKS_PK, after, n)).map((r) => r.doc) : [],
      limit.macs,
      async (macId) => {
        sum.devreqsDropped += await sweepDevreqs(store, macId, now());
        sum.feedRowsPruned += await feed.prune(macId, now() - CHANNEL_FEED_RETENTION_MS, limit.feedDelete);
      },
      expired,
    );
    return sum;
  });
  return out;
}

module.exports = {
  runUpkeep,
  CHANNEL_FEED_RETENTION_MS,
  sweepRows,
  sweepDevreqs,
  LIMITS,
  IDEM_TTL_MS,
  RATE_STALE_MS,
  DEVREQ_STALE_MS,
};
