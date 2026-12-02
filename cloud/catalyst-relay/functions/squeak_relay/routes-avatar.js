// The avatar family's route: /account/avatar for a Mac key, the operator or the signed-in account. It decides which
// caller it is from the principal and never reads a raw header.
const ROUTES = [
  {
    id: "/account/avatar",
    stage: "account",
    match: (c) => c.route === "/account/avatar",
    async run(x, c) {
      const { who, mac, res, url, method } = c;
      if (mac) return await x.handleAvatarMac(res, url, method, mac);
      if (who.relayGiven) {
        if (!who.operator) return x.send(res, 401);
        return await x.handleAvatarMac(res, url, method);
      }
      // a pond token is never an account
      if (who.pondToken !== undefined) return x.send(res, 401);
      return await x.handleAccountCookie(c.req, res, url, c.route, method);
    },
  },
];

module.exports = { ROUTES };
