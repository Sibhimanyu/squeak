// Short-lived state in Catalyst Cache (ADR 0011, "What moves" 3; issue #840). The relay's store port (`deps.store`) is wrapped so
// that the pks in RULES go to a Cache segment with a TTL instead of being NoSQL documents rewritten every minute. Nothing else
// in the relay changes: callers still say store.get/put/del.
//
// Port (the second one this file knows): cache { get(key) -> string|null, put(key, value, ttlHours) -> void, del(key) -> void }.
//   Catalyst Cache in index.js (cache-catalyst.js), memory in tests (cache-memory.js).
//
// What moved (the reasoning is in docs/cloud-layer.md, "Short-lived state in Cache"):
//   macseen/<macId>: the Mac's `seenAt` stamp, {at}. Tiny; read for online (<3 min) and asleep (<12 h). Cache's TTL tops out at 48 h,
//   and "offline" has no upper bound, so NoSQL keeps a floor copy written at most every floorMs: a Mac that has been gone for days
//   still reads as offline with a seenAt, as before.
// What did not: `lastseen/<user>` (written once per lapse, not rewritten; must outlive 48 h) and `channels/<c>/live` (listed by
// readers, which Cache cannot do; some of those documents are not short-lived). See the ADR's "Verify before building".
//
// A Cache error is never fatal: a put falls back to NoSQL, a get that errors or misses reads NoSQL, a delete always reaches NoSQL.
const HOUR_MS = 60 * 60 * 1000;
/** Cache's TTL ceiling (hours); a put with a longer one is refused by the service. */
const MAX_TTL_HOURS = 48;

const RULES = [
  {
    pk: "macseen",
    key: (doc) => `macseen:${doc}`,
    ttlHours: MAX_TTL_HOURS,
    /** The NoSQL copy that outlives Cache's 48 h (offline Macs): written at most this often per key per instance. */
    floorMs: 6 * HOUR_MS,
  },
];

/** `withShortLived(store, cache, { now?, rules?, log?, floorSeen? })`: `store` itself when there is no cache. */
function withShortLived(store, cache, { now, rules = RULES, log, floorSeen } = {}) {
  if (!cache) return store;
  const clock = now || Date.now;
  const say = log || (() => {});
  const ruleOf = (pk) => rules.find((r) => r.pk === pk);
  // When each key last reached NoSQL: warm-instance memory, so the caller passes a Map that outlives one request (the function
  // builds the relay per request; index.js).
  const floored = floorSeen || new Map();
  const soft = (what, e) => say(`cache ${what} failed, using NoSQL: ${e && e.message ? e.message : e}`);

  return {
    ...store,
    async get(pk, doc) {
      const rule = ruleOf(pk);
      if (rule) {
        try {
          const hit = await cache.get(rule.key(doc));
          if (typeof hit === "string" && hit) return hit;
        } catch (e) {
          soft("get", e);
        }
      }
      return store.get(pk, doc);
    },
    async put(pk, doc, json) {
      const rule = ruleOf(pk);
      if (!rule) return store.put(pk, doc, json);
      try {
        await cache.put(rule.key(doc), json, rule.ttlHours);
      } catch (e) {
        soft("put", e);
        return store.put(pk, doc, json);
      }
      const at = clock();
      const last = floored.get(rule.key(doc));
      if (last !== undefined && at >= last && at - last < rule.floorMs) return undefined;
      floored.set(rule.key(doc), at);
      // The floor copy is only for a Mac gone longer than Cache keeps it: a failure here loses nothing a reader needs now.
      await Promise.resolve(store.put(pk, doc, json)).catch((e) => soft("floor put", e));
      return undefined;
    },
    async del(pk, doc) {
      const rule = ruleOf(pk);
      if (rule) {
        floored.delete(rule.key(doc));
        await Promise.resolve(cache.del(rule.key(doc))).catch((e) => soft("del", e));
      }
      return store.del(pk, doc);
    },
  };
}

module.exports = { withShortLived, RULES, MAX_TTL_HOURS };
