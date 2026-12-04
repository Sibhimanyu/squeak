// The Catalyst Cache segment behind the cache port (short-lived.js). UNMEASURED against a live project: written from the
// catalyst-cache skill and @zcatalyst/cache 1.0.0's typings (`segment.put(key, value, hours)`, `getValue(key)`, `update(key, value,
// hours)`, `delete(key)`). Facts it leans on: values are strings, TTL is in hours (max 48), `update` without a TTL resets it to 48,
// and `delete` leaves the key with a null value (so a null read is a miss, never an error). The owner creates the segment
// (docs/cloud-layer.md, "Short-lived state in Cache"); nothing here creates one.
const status = (e) => Number((e && (e.statusCode || e.status)) || 0);

/** `createCatalystCache(segment)`: `segment` is `new Cache(app).segment(id)` from @zcatalyst/cache. */
function createCatalystCache(segment) {
  return {
    async get(key) {
      try {
        const v = await segment.getValue(key);
        return typeof v === "string" && v ? v : null;
      } catch (e) {
        if (status(e) === 404) return null;
        throw e;
      }
    },
    async put(key, value, ttlHours) {
      try {
        await segment.put(key, value, ttlHours);
      } catch {
        // The key exists (or the put failed): an update with the TTL passed, so it is not reset to 48 h. A real outage throws again.
        await segment.update(key, value, ttlHours);
      }
    },
    async del(key) {
      try {
        await segment.delete(key);
      } catch (e) {
        if (status(e) !== 404) throw e;
      }
    },
  };
}

module.exports = { createCatalystCache };
