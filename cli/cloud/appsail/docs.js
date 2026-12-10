// The small shared items (one per user, per invited email, per repository) kept in memory and written back to the store.
// This process is the only writer, so a cached item is never stale: an item is read from the store once, on first touch
// after a start, and every change after that is one write. Writes to one item run in order, each sending the item as it is
// when its turn comes (so two quick changes can be one write's worth of truth, never reordered).
const MISSING_TTL_MS = 60 * 1000;
const MISSING_MAX = 2000;

function createDocs(store) {
  const mem = new Map();
  const missing = new Map();
  const key = (pk, doc) => `${pk}\u0000${doc}`;

  /** The item as an object (shared, mutable), or null when there is none. One store read on the first touch, none after. */
  async function get(pk, doc) {
    const k = key(pk, doc);
    const hit = mem.get(k);
    if (hit) return hit.loading ? hit.loading : hit.value;
    const miss = missing.get(k);
    if (miss && Date.now() - miss < MISSING_TTL_MS) return null;
    const entry = { value: null, exists: false, loading: null, chain: Promise.resolve() };
    entry.loading = store.get(pk, doc).then(
      (json) => {
        entry.loading = null;
        if (!json) {
          mem.delete(k);
          if (missing.size >= MISSING_MAX) missing.clear();
          missing.set(k, Date.now());
          return null;
        }
        entry.value = JSON.parse(json);
        entry.exists = true;
        return entry.value;
      },
      (e) => {
        mem.delete(k);
        throw e;
      },
    );
    mem.set(k, entry);
    return entry.loading;
  }

  /** Makes `value` the item and writes it (one store call). A failed write forgets the cached item so the next touch re-reads it. */
  function save(pk, doc, value) {
    const k = key(pk, doc);
    let entry = mem.get(k);
    if (!entry) {
      entry = { value, exists: false, loading: null, chain: Promise.resolve() };
      mem.set(k, entry);
    } else entry.value = value;
    missing.delete(k);
    const e = entry;
    const turn = e.chain.then(async () => {
      await store.put(pk, doc, JSON.stringify(e.value), e.exists);
      e.exists = true;
    });
    e.chain = turn.catch(() => undefined);
    return turn.catch((err) => {
      mem.delete(k);
      throw err;
    });
  }

  return { get, save };
}

module.exports = { createDocs };
