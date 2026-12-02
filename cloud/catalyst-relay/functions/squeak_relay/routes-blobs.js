// The blobs family's route: /blob, the sealed pictures and files of a Pond (blobs.js). Matching only; the handler stays
// in handler.js. It never reads a raw header (it takes the principal).
const ROUTES = [
  {
    id: "/blob",
    stage: "scoped",
    match: (c) => c.route === "/blob",
    run: (x, c) => x.handleBlob(c.req, c.res, c.url, c.method, c.mac, c.who),
  },
];

module.exports = { ROUTES };
