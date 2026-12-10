// The CLI backend's own corner of the NoSQL table: every partition key it uses is prefixed, so nothing here can collide with
// the app relay's rows in the same project (feed seqs, Ponds, sign-in requests and names are all separate).
const PREFIX = "sqcli/";

function prefixed(store, prefix = PREFIX) {
  const p = (pk) => `${prefix}${pk}`;
  return {
    ready: () => store.ready(),
    get: (pk, doc) => store.get(p(pk), doc),
    put: (pk, doc, json) => store.put(p(pk), doc, json),
    del: (pk, doc) => store.del(p(pk), doc),
    list: (pk) => store.list(p(pk)),
    claim: (pk, doc, json) => store.claim(p(pk), doc, json),
    range: (pk, afterDoc, limit) => store.range(p(pk), afterDoc, limit),
  };
}

module.exports = { prefixed, PREFIX };
