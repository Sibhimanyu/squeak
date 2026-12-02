// The Zoho photo family's routes: start, callback and the one-time hand-over, for the signed-in account only. They run
// before authenticate (never a Mac key, never the relay key). It never reads a raw header.
const ROUTES = [
  {
    id: "GET /account/zoho-photo[/start|/callback]",
    stage: "open",
    match: ({ route }) =>
      route === "/account/zoho-photo" ||
      route === "/account/zoho-photo/start" ||
      route === "/account/zoho-photo/callback",
    run: (x, c) => x.handleZohoPhoto(c.req, c.res, c.url, c.route, c.method),
  },
];

module.exports = { ROUTES };
