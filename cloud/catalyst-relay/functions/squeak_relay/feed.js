// The Pond change feed (docs/cloud-layer.md, "Sequence numbers and the change feed"; ADR 0005; spec: Cloud, "Every write gets
// a sequence number"). Every content write in a Pond gets the Pond's next `seq`, and a device asks "what changed since N".
//
// The counter. Catalyst NoSQL and Data Store have no transactions and no conditional update, but a unique key refuses a
// second insert. So the seq IS a row: `feed/<pondId>` / `<seq, 12 digits>` holds the change itself, and a writer takes
// seq n by inserting row n, which only one writer can do. A refused insert means someone else took n: the writer finds
// the end of the log and tries the next number. Properties, all from that one rule:
//   - unique: two writers never hold the same seq (the store refuses the second insert);
//   - gapless and in order: a writer tries n only after the rows below n were seen to exist (the walk to the end of the
//     log reads them, and the hint below is written only after its row), so a reader that has seen seq 7 has seen 1..6;
//   - atomic with the content: the row carries the whole document, so a reader never sees a seq whose document is not
//     there yet (no "pending" state to skip).
// `feedhead/<pondId>` is a lower-bound hint, written every HINT_EVERY seqs, only so finding the end of the log reads a few
// rows instead of all of them. A stale or lost hint costs reads, never correctness.
//
// The store port (index.js, tests): claim(pk, doc, json) -> true, or false when the row exists (insert only, never an
// overwrite); range(pk, afterDoc|null, limit) -> [{doc, json}] strictly after afterDoc, ascending by doc. A store without
// both has no feed: writes go unstamped and /changes answers 404, so every older deployment behaves as before.
const { FEED_PK, HEAD_PK, FLOOR_PK } = require("./relay-keys");
const PAD = 12;
const HINT_EVERY = 8;
const PAGE = 100;
const MAX_TRIES = 40;

const pad = (n) => String(n).padStart(PAD, "0");
/** The content kinds of a Pond channel: the ones that are stamped and appear in the feed (relay-owned kinds, history and Mac-channel kinds do not). */
const { FEED_KINDS } = require("./kinds");

function createFeed(store) {
  const enabled = typeof store.claim === "function" && typeof store.range === "function";
  const pk = (pondId) => `${FEED_PK}/${pondId}`;

  /** The highest seq in the log, found by walking forward from `from` (a seq known to exist, or 0). */
  async function endFrom(pondId, from) {
    let h = from;
    for (;;) {
      const rows = await store.range(pk(pondId), h === 0 ? null : pad(h), PAGE);
      if (!rows.length) return h;
      h = Number(rows[rows.length - 1].doc);
      if (rows.length < PAGE) return h;
    }
  }
  async function head(pondId) {
    const hint = Number(await store.get(HEAD_PK, pondId)) || 0;
    return endFrom(pondId, hint);
  }

  /** Takes the Pond's next seq for { kind, id, doc|null }; returns it, or null when the store has no feed. */
  async function append(pondId, change) {
    if (!enabled) return null;
    let n = (await head(pondId)) + 1;
    for (let tries = 0; tries < MAX_TRIES; tries++) {
      const row = JSON.stringify({ seq: n, kind: change.kind, id: change.id, doc: change.doc ?? null, at: Date.now() });
      if (await store.claim(pk(pondId), pad(n), row)) {
        if (n % HINT_EVERY === 0) await store.put(HEAD_PK, pondId, String(n)).catch(() => undefined);
        return n;
      }
      n = (await endFrom(pondId, n)) + 1;
    }
    throw Object.assign(new Error("seq contention"), { status: 503 });
  }

  /** { changes: [{seq, kind, id, doc|null}], next, more }: at most `limit` changes after `since`; `since` "head" asks only for the end. */
  async function changes(pondId, since, limit) {
    if (since === "head") return { changes: [], next: await head(pondId), more: false };
    const take = Math.min(Math.max(Math.floor(limit) || PAGE, 1), PAGE);
    const rows = await store.range(pk(pondId), since === 0 ? null : pad(since), take + 1);
    // A first row past `since + 1` is a gap. A gap alone proves nothing (a seq can be taken and its row never written), so only
    // a feed that was pruned (prune below records `feedfloor/<id>` = the highest deleted seq) answers reset, and only to a
    // cursor below that floor: it missed deleted rows, re-reads everything and takes `next` (the end) as its cursor. A feed never
    // pruned has no floor and pages exactly as before; the floor is read only when there is a gap.
    if (rows.length && Number(rows[0].doc) > since + 1) {
      const floor = Number(await store.get(FLOOR_PK, pondId)) || 0;
      if (since < floor) return { reset: true, changes: [], next: await head(pondId), more: false };
    }
    const page = rows.slice(0, take).map((r) => {
      const c = JSON.parse(r.json);
      return { seq: c.seq, kind: c.kind, id: c.id, doc: c.doc };
    });
    return { changes: page, next: page.length ? page[page.length - 1].seq : since, more: rows.length > take };
  }

  /** The newest change's seq and when it was written (epoch ms): metadata only, never the document. { seq: 0, at: 0 } when empty or no feed. */
  async function newest(pondId) {
    if (!enabled) return { seq: 0, at: 0 };
    const seq = await head(pondId);
    if (seq === 0) return { seq: 0, at: 0 };
    let at = 0;
    try {
      const row = await store.get(pk(pondId), pad(seq));
      at = row ? Number(JSON.parse(row).at) || 0 : 0;
    } catch {
      at = 0;
    }
    return { seq, at };
  }

  /**
   * Retention (upkeep.js): deletes up to `max` of the oldest rows of one feed that were written at or before `before` (epoch ms),
   * and never the newest row, so the end of the log stays readable and a cursor can still tell where the head is. Rows are in
   * time order, so it stops at the first one that is young enough. Returns how many it deleted; a second call finds nothing.
   */
  async function prune(pondId, before, max) {
    if (!enabled || max < 1) return 0;
    const rows = await store.range(pk(pondId), null, max + 1);
    // A short read ends at the newest row: keep it. A full read has the newest further on.
    const candidates = rows.length <= max ? rows.slice(0, -1) : rows.slice(0, max);
    const doomed = [];
    for (const r of candidates) {
      let at = null;
      try {
        at = Number(JSON.parse(r.json).at);
      } catch {
        at = null;
      }
      if (Number.isFinite(at) && at > before) break;
      doomed.push(r.doc);
    }
    if (!doomed.length) return 0;
    // The floor goes down first: a reader never sees the gap without it.
    await store.put(FLOOR_PK, pondId, String(Number(doomed[doomed.length - 1])));
    for (const doc of doomed) await store.del(pk(pondId), doc);
    const deleted = doomed.length;
    return deleted;
  }

  return { enabled, append, changes, head, newest, prune };
}

module.exports = { createFeed, FEED_KINDS, FEED_PK, HEAD_PK, FLOOR_PK };
