// The people family's routes: the account's Ponds and overview, leaving, device requests into a Pond, a Pond's read and
// notified calls, its people and roles, and the owner Mac's member-account list. Matching only; the handlers stay in
// handler.js and the membership rules in pond-access.js. It never reads a raw header (it takes the principal).
const ROUTES = [
  {
    id: "GET /account/overview",
    stage: "account",
    match: (c) => c.route === "/account/overview",
    run: (x, c) => x.handleOverview(c.req, c.res, c.method),
  },
  {
    id: "GET /account/ponds",
    stage: "account",
    match: (c) => c.route === "/account/ponds",
    run: (x, c) => x.handleAccountPonds(c.req, c.res, c.method, c.mac),
  },
  {
    id: "POST /account/pond-leaves",
    stage: "account",
    match: (c) => c.route === "/account/pond-leaves",
    run: (x, c) => x.handlePondLeave(c.req, c.res, c.method, c.mac),
  },
  {
    id: "POST /account/pond-devices",
    stage: "account",
    match: (c) => c.route === "/account/pond-devices",
    run: (x, c) => x.handlePondDevice(c.req, c.res, c.method, c.mac),
  },
  {
    id: "/ponds/<id>/read",
    stage: "account",
    match: (c) => /^\/ponds\/([^/]+)\/read$/.exec(c.route),
    run: (x, c) => x.handleRead(c.req, c.res, c.method, c.mac, c.m[1]),
  },
  {
    id: "/ponds/<id>/notified",
    stage: "account",
    match: (c) => /^\/ponds\/([^/]+)\/notified$/.exec(c.route),
    run: (x, c) => x.handleRead(c.req, c.res, c.method, c.mac, c.m[1], true),
  },
  {
    id: "/ponds/<id>[/people | /members/<user>[/role]]",
    stage: "account",
    match: (c) => {
      const m = /^\/ponds\/([^/]+)(?:\/(people)|\/members\/([^/]+)\/role|\/members\/([^/]+))?$/.exec(c.route);
      return m && !(m[4] === "accounts" || m[3] === "accounts") && (m[2] || m[3] || m[4] || c.method === "DELETE")
        ? m
        : null;
    },
    run: (x, c) =>
      x.handlePondPeople(
        c.req,
        c.res,
        c.method,
        c.mac,
        c.m[1],
        c.m[3] || c.m[4] || null,
        c.m[2] ? "people" : c.m[3] ? "role" : null,
      ),
  },
  {
    id: "POST /ponds/<id>/members/accounts",
    stage: "account",
    match: (c) => (c.mac || c.who.operator ? /^\/ponds\/([^/]+)\/members\/accounts$/.exec(c.route) : null),
    run: (x, c) => x.handlePondAccounts(c.req, c.res, c.method, c.mac, c.m[1]),
  },
];

module.exports = { ROUTES };
