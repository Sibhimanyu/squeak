// The in-memory double for the cache port (short-lived.js): a TTL in hours on a clock the test owns, and `state.failing` to make
// every call throw (a Cache outage).
function createMemoryCache(now = Date.now) {
  const rows = new Map();
  const state = { failing: false, puts: 0 };
  const check = () => {
    if (state.failing) throw new Error("cache down");
  };
  return {
    state,
    async get(key) {
      check();
      const r = rows.get(key);
      if (!r) return null;
      if (now() >= r.expires) {
        rows.delete(key);
        return null;
      }
      return r.value;
    },
    async put(key, value, ttlHours) {
      check();
      if (!(ttlHours > 0 && ttlHours <= 48)) throw new Error("ttl must be 1..48 hours");
      state.puts += 1;
      rows.set(key, { value, expires: now() + ttlHours * 3600_000 });
    },
    async del(key) {
      check();
      rows.delete(key);
    },
  };
}

module.exports = { createMemoryCache };
