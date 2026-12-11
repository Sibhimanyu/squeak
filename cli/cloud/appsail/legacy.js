// Reads what Squeak 0.2.x kept (one-off, read-only) so a Pond made under 0.2 shows up under 0.3. 0.2 stored every Pond as rows
// under the `sqcli/` prefix, with its history as an event log:
//   sqcli/cli/<pondId>        meta, m:<userId> (a Member), inv:<emailHash> (an invite), seen:<duckId>
//   sqcli/cli-user/<userId>   <pondId> -> {role}      sqcli/cli-invite/<emailHash>   <pondId> -> {expiresAt}
//   sqcli/feed/<pondId>       <seq, 12 digits> -> {seq, kind, id, doc}: the events
// 0.3 keeps one state item per Pond (ponds.js). `readPond` folds the old rows into that item's shape; nothing is written here.
const crypto = require("node:crypto");
const { emptyState, apply } = require("./events");
const { normEmail } = require("./ids");

const hash = (s) => crypto.createHash("sha256").update(String(s)).digest("hex").slice(0, 32);
const parse = (json) => {
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
};
const ALL = 2000;
const RECENT = 40;

function createLegacy(store) {
  const list = (pk) => store.range(`sqcli/${pk}`, null, ALL);

  const pondIdsOfUser = async (userId) => (await list(`cli-user/${userId}`)).map((r) => r.doc);
  const pondIdsOfInvite = async (email) => (await list(`cli-invite/${hash(normEmail(email))}`)).map((r) => r.doc);

  /** The Pond in 0.3's state-item shape, or null when 0.2 had no such Pond. `events` are for the log rows. */
  async function readPond(id) {
    const out = { meta: null, members: {}, invites: {}, seen: {} };
    for (const r of await list(`cli/${id}`)) {
      const v = parse(r.json);
      if (!v) continue;
      if (r.doc === "meta") out.meta = v;
      else if (r.doc.startsWith("m:")) out.members[r.doc.slice(2)] = v;
      else if (r.doc.startsWith("inv:")) out.invites[r.doc.slice(4)] = v;
      else if (r.doc.startsWith("seen:")) out.seen[r.doc.slice(5)] = v;
    }
    if (!out.meta) return null;
    const events = [];
    let after = null;
    for (;;) {
      const rows = await store.range(`sqcli/feed/${id}`, after, 100);
      for (const r of rows) {
        const c = parse(r.json);
        if (c && c.doc) events.push({ ...c.doc, seq: c.seq });
      }
      if (rows.length < 100) break;
      after = rows[rows.length - 1].doc;
    }
    const state = emptyState();
    for (const e of events) {
      apply(state, e);
      state.seq = Math.max(state.seq, e.seq);
    }
    return { ...out, state, recent: events.slice(-RECENT), events };
  }

  return { pondIdsOfUser, pondIdsOfInvite, readPond };
}

module.exports = { createLegacy };
