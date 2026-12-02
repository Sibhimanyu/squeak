// The devices family's routes: an account's device list, register and remove. Matching only; the handler stays in
// handler.js. It never reads a raw header (it takes the principal).
const ROUTES = [
  {
    id: "/account/devices[/<deviceId>]",
    stage: "account",
    match: (c) => c.route === "/account/devices" || c.route.startsWith("/account/devices/"),
    run: (x, c) => x.handleAccountDevices(c.req, c.res, c.url, c.route, c.method, c.mac),
  },
];

module.exports = { ROUTES };
