// An in-memory Squeak CLI backend for the CLI's tests (cli/docs/api.md). `startCliRelay()` runs the real handler
// (cli/cloud/functions/squeak_cli/handler.js) over a real local HTTP server on a random port, with an in-memory store and a fake
// mailer, and nothing else: no Catalyst, no live backend, no fixed port.
//
//   const relay = await startCliRelay();
//   relay.url                      "http://127.0.0.1:<port>": the backend's origin (the CLI's SQUEAK_RELAY_URL)
//   await relay.signIn(email, name)  mints a CLI token (what `squeak login` ends with) for that person, with no browser:
//                                  the string to send as `x-squeak-cli`. The same email always gives the same account.
//   relay.browserSession(user|null)  who the "browser" is signed in as ({email, name}), for the device sign-in's approve
//                                  step (the confirm page at /approve); null signs the browser out.
//   relay.mails                    every email the relay sent: [{to, subject, text, html}]
//   relay.advance(ms) / relay.now()  moves the relay's clock (presence, expiry, the 24 hour goodbye) / reads it
//   relay.breakStore(error|null)   makes every store call throw `error` (a transient one gives 503 busy); null heals it
//   await relay.close()            stops the server
//
// Duck names are handed out in list order (Ember, Pip, Puddle, ...) so tests can name them.
// The Pond routes are under `${url}/cli/...` exactly as documented in cli/docs/api.md.
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

const require = createRequire(import.meta.url);
const fn = new URL("../functions/squeak_cli/", import.meta.url).pathname;
const { createCliBackend } = require(`${fn}handler.js`);
const { PREFIX } = require(`${fn}db.js`);
const scoped = require(`${fn}scoped.js`);

/** The secret the fixture's backend signs tokens under (the real one is the function's SQUEAK_CLI_KEY). */
export const RELAY_KEY = "k".repeat(43);
/** The web app's origin the fixture's backend allows (CORS and the handoff return). */
export const WEB_ORIGIN = "https://squeak-cli.test";

export interface CliRelay {
  url: string;
  signIn(email: string, name: string): Promise<string>;
  /** The account token the hosted-login handoff gives a browser (what the CLI's web app sends as x-squeak-account). */
  webToken(email: string, name: string): Promise<string>;
  browserSession(user: { email: string; name: string } | null): void;
  /** What a person does with the terminal's link, signed in: opens it, reads the confirm, presses Approve. Returns the final page's text. */
  approveInBrowser(link: string): Promise<string>;
  /** Set true to make the next emails fail, as when the mail service is down. */
  failMail: boolean;
  mails: Array<{ to: string; subject: string; text: string; html: string }>;
  advance(ms: number): void;
  now(): number;
  breakStore(error: Error | null): void;
  close(): Promise<void>;
}

export const userIdOf = (email: string) =>
  `u-${createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 12)}`;

export async function startCliRelay(): Promise<CliRelay> {
  const rows = new Map<string, string>();
  const k = (pk: string, doc: string) => `${pk}\u0000${doc}`;
  const clock = { t: Date.now() };
  let broken: Error | null = null;
  const guard = <T>(fnc: () => T): T => {
    if (broken) throw broken;
    return fnc();
  };
  const inPk = (pk: string) =>
    [...rows]
      .filter(([key]) => key.startsWith(`${pk}\u0000`))
      .map(([key, json]) => ({ doc: key.split("\u0000")[1]!, json }))
      .sort((a, b) => (a.doc < b.doc ? -1 : 1));
  const store = {
    ready: async () => true,
    get: async (pk: string, doc: string) => guard(() => rows.get(k(pk, doc)) ?? null),
    put: async (pk: string, doc: string, json: string) => guard(() => void rows.set(k(pk, doc), json)),
    del: async (pk: string, doc: string) => guard(() => void rows.delete(k(pk, doc))),
    list: async (pk: string) => guard(() => inPk(pk)),
    claim: async (pk: string, doc: string, json: string) =>
      guard(() => {
        if (rows.has(k(pk, doc))) return false;
        rows.set(k(pk, doc), json);
        return true;
      }),
    range: async (pk: string, after: string | null, limit: number) =>
      guard(() =>
        inPk(pk)
          .filter((r) => after === null || r.doc > after)
          .slice(0, limit),
      ),
  };
  const session: { user: { userId: string; email: string; name: string } | null } = { user: null };
  const mails: CliRelay["mails"] = [];
  const mailState = { fail: false };
  const handle = createCliBackend({
    key: RELAY_KEY,
    store,
    now: () => clock.t,
    mail: {
      send: async (m: CliRelay["mails"][number]) => {
        if (mailState.fail) throw new Error("mail service down");
        mails.push(m);
      },
    },
    currentUser: async () => session.user,
    webOrigins: [WEB_ORIGIN],
    random: () => 0, // Duck names come off the list in order: Ember, Pip, Puddle ...
    log: () => undefined,
  });
  const server = createServer((req, res) => void handle(req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    mails,
    get failMail() {
      return mailState.fail;
    },
    set failMail(v: boolean) {
      mailState.fail = v;
    },
    now: () => clock.t,
    advance: (ms) => void (clock.t += ms),
    breakStore: (e) => void (broken = e),
    browserSession(user) {
      session.user = user ? { userId: userIdOf(user.email), email: user.email, name: user.name } : null;
    },
    async approveInBrowser(link) {
      const page = await (await fetch(link)).text();
      const field = (n: string) => new RegExp(`name="${n}" value="([^"]*)"`).exec(page)?.[1] ?? "";
      const r = await fetch(link, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ request: field("request"), token: field("token") }),
      });
      return r.text();
    },
    async signIn(email, name) {
      const userId = userIdOf(email);
      rows.set(k(`${PREFIX}names`, userId), JSON.stringify({ name, email, at: clock.t }));
      return scoped.issueCliToken(RELAY_KEY, userId, email, clock.t).token as string;
    },
    async webToken(email, name) {
      const userId = userIdOf(email);
      rows.set(k(`${PREFIX}names`, userId), JSON.stringify({ name, email, at: clock.t }));
      return scoped.issueWebToken(RELAY_KEY, userId, email, clock.t).token as string;
    },
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections?.();
        server.close(() => r());
      }),
  };
}
