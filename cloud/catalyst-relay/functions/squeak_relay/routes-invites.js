// The invitations family's routes: the public preview, an account's own invitations, Join/Decline, and a Pond's share and
// invite verbs. Matching only; the handlers stay in handler.js. It never reads a raw header (it takes the principal).
const ROUTES = [
  {
    id: "GET /invites/preview",
    stage: "open",
    match: (c) => c.route === "/invites/preview",
    run: (x, c) => x.handleInvitePreview(c.res, c.url, c.method),
  },
  {
    id: "POST /account/invitations/<id>/{join,decline}",
    stage: "account",
    match: (c) => /^\/account\/invitations\/([A-Za-z0-9_-]{1,100})\/(join|decline)$/.exec(c.route),
    run: (x, c) => x.handleInvitation(c.req, c.res, c.method, c.mac, c.m[1], c.m[2]),
  },
  {
    id: "/account/invitations, /invites",
    stage: "account",
    match: (c) => c.route === "/account/invitations" || c.route === "/invites",
    run: (x, c) => x.handleMyInvites(c.req, c.res, c.method, c.mac),
  },
  {
    id: "/ponds/<id>/share",
    stage: "account",
    match: (c) => /^\/ponds\/([^/]+)\/share$/.exec(c.route),
    run: (x, c) => x.handlePondInvites(c.req, c.res, c.method, c.mac, [c.m[1], "share"]),
  },
  {
    id: "/ponds/<id>/invites[/<invite>/{resend,withdraw,again}]",
    stage: "account",
    match: (c) => /^\/ponds\/([^/]+)\/invites(?:\/([^/]+)\/(resend|withdraw|again))?$/.exec(c.route),
    run: (x, c) => x.handlePondInvites(c.req, c.res, c.method, c.mac, [c.m[1], "invites", c.m[2], c.m[3]]),
  },
];

module.exports = { ROUTES };
