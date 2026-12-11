// An in-memory Squeak CLI backend for the CLI's tests (cli/docs/api.md, cli/docs/adr/0003-catalyst-usage.md). `startCliRelay()` runs
// the real API handler (cli/cloud/appsail/handler.js) and the real login function (cli/cloud/functions/squeak_cli/handler.js) over
// two real local HTTP servers on random ports, with an in-memory store that counts every call, and nothing else: no Catalyst,
// no live backend, no fixed port.
//
//   const relay = await startCliRelay();
//   relay.url                      "http://127.0.0.1:<port>": the API (the CLI's SQUEAK_RELAY_URL)
//   relay.signInUrl                the login function: /approve and /account/handoff
//   await relay.signIn(email, name)  mints a CLI token (what `squeak login` ends with) for that person, with no browser:
//                                  the string to send as `x-squeak-cli`. The same email always gives the same account.
//   relay.browserSession(user|null)  who the "browser" is signed in as ({email, name}), for the device sign-in's approve
//                                  step (the confirm page at /approve); null signs the browser out.
//   relay.mails                    every email the relay sent: [{to, subject, text, html}]
//   relay.advance(ms) / relay.now()  moves the relay's clock (presence, expiry, the 24 hour goodbye) / reads it
//   relay.breakStore(error|null)   makes every store call throw `error` (a transient one gives 503 busy); null heals it
//   relay.storeCalls() / resetStoreCalls()  every call that reached the store since the last reset: [{op, pk}]
//   relay.stallStore()             holds every store call until the returned function is called
//   relay.restart()                a new server process over the same stored data (memory gone)
//   relay.flush()                  the once-a-minute presence flush, now
//   await relay.close()            stops the servers
//
// Duck names are handed out in list order (Ember, Pip, Puddle, ...) so tests can name them.
// The Pond routes are under `${url}/cli/...` exactly as documented in cli/docs/api.md.
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { FakeCliq } from "./fake-cliq.js";

const require = createRequire(import.meta.url);
const api = new URL("../appsail/", import.meta.url).pathname;
const login = new URL("../functions/squeak_cli/", import.meta.url).pathname;
const { createCliBackend } = require(`${api}handler.js`);
const scoped = require(`${api}scoped.js`);
const { createLoginFunction } = require(`${login}handler.js`);
const { createBridge } = require(`${login}bridge.js`);

/** The secret the fixture's backend signs tokens under (the real one is SQUEAK_CLI_KEY). */
export const RELAY_KEY = "k".repeat(43);
/** The web app's origin the fixture's backend allows (CORS and the handoff return). */
/** Where the fixture's hosted login ends its session (the real one is the accounts domain). */
export const LOGOUT_BASE = "https://accounts.test/accounts/p/1/logout";
export const WEB_ORIGIN = "https://squeak-cli.test";

export interface CliRelay {
  url: string;
  signInUrl: string;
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
  storeCalls(): Array<{ op: string; pk: string }>;
  resetStoreCalls(): void;
  stallStore(): () => void;
  restart(): void;
  /** The fake Zoho Cliq the backend calls (cli/cloud/test/fake-cliq.ts). */
  cliq: FakeCliq;
  /** The Cliq mirror's catch-up tick, now (the server runs it every few seconds). */
  tick(): Promise<void>;
  /** Puts a raw row in the store, as left there by an earlier Squeak. */
  seedRow(pk: string, doc: string, json: string): void;
  flush(): Promise<void>;
  close(): Promise<void>;
}

export const userIdOf = (email: string) =>
  `u-${createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 12)}`;

export async function startCliRelay(): Promise<CliRelay> {
  const rows = new Map<string, string>();
  const k = (pk: string, doc: string) => `${pk}\u0000${doc}`;
  const clock = { t: Date.now() };
  let broken: Error | null = null;
  let hold: Promise<void> | null = null;
  let calls: Array<{ op: string; pk: string }> = [];
  const touch = async (op: string, pk: string) => {
    calls.push({ op, pk });
    if (hold) await hold;
    if (broken) throw broken;
  };
  const inPk = (pk: string) =>
    [...rows]
      .filter(([key]) => key.startsWith(`${pk}\u0000`))
      .map(([key, json]) => ({ doc: key.split("\u0000")[1]!, json }))
      .sort((a, b) => (a.doc < b.doc ? -1 : 1));
  const store = {
    get: async (pk: string, doc: string) => (await touch("get", pk), rows.get(k(pk, doc)) ?? null),
    put: async (pk: string, doc: string, json: string, _exists: boolean) => (
      await touch("put", pk),
      void rows.set(k(pk, doc), json)
    ),
    insert: async (pk: string, items: Array<{ doc: string; json: string }>) => (
      await touch("insert", pk),
      void items.forEach((i) => rows.set(k(pk, i.doc), i.json))
    ),
    del: async (pk: string, doc: string) => (await touch("del", pk), void rows.delete(k(pk, doc))),
    range: async (pk: string, after: string | null, limit: number) => (
      await touch("range", pk),
      inPk(pk)
        .filter((r) => after === null || r.doc > after)
        .slice(0, limit)
    ),
    probe: async () => void (await touch("probe", "squeak/probe")),
  };
  const session: { user: { userId: string; email: string; name: string } | null } = { user: null };
  const mails: CliRelay["mails"] = [];
  const mailState = { fail: false };
  let apiUrl = "";
  let signInUrl = "";
  const cliq = new FakeCliq(() => clock.t);
  const makeApi = () =>
    createCliBackend({
      key: RELAY_KEY,
      store,
      now: () => clock.t,
      mail: {
        send: async (m: CliRelay["mails"][number]) => {
          if (mailState.fail) throw new Error("mail service down");
          mails.push(m);
        },
      },
      approveBase: () => signInUrl,
      webOrigins: [WEB_ORIGIN],
      cors: true,
      apiUrl: () => apiUrl,
      cliqFetch: cliq.fetch,
      cliqTune: { postTimeoutMs: 1000, ackWaitMs: 300, pingWaitMs: 300, retryBaseMs: 20, pingEveryMs: 50 },
      random: () => 0, // Duck names come off the list in order: Ember, Pip, Puddle ...
      log: () => undefined,
    });
  let backend = makeApi();
  let loginFn: (req: unknown, res: unknown) => unknown = () => undefined;
  const apiServer = createServer((req, res) => void backend(req, res));
  const loginServer = createServer((req, res) => void loginFn(req, res));
  for (const s of [apiServer, loginServer]) await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const urlOf = (s: typeof apiServer) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  apiUrl = urlOf(apiServer);
  signInUrl = urlOf(loginServer);
  loginFn = createLoginFunction({
    key: RELAY_KEY,
    bridge: createBridge({ apiUrl, key: RELAY_KEY, now: () => clock.t }),
    currentUser: async () => session.user,
    logoutBase: LOGOUT_BASE,
    publicUrl: signInUrl,
    webOrigins: [WEB_ORIGIN],
    log: () => undefined,
  });
  const seed = (email: string, name: string) => {
    const userId = userIdOf(email);
    const key = k("user/" + userId, "u");
    const had = rows.get(key) ? JSON.parse(rows.get(key)!) : { ponds: {} };
    rows.set(key, JSON.stringify({ ...had, name, email }));
    return userId;
  };
  return {
    url: apiUrl,
    signInUrl,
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
    storeCalls: () => calls,
    resetStoreCalls: () => void (calls = []),
    stallStore() {
      let release = () => undefined as void;
      hold = new Promise<void>((r) => (release = r));
      return () => {
        hold = null;
        release();
      };
    },
    cliq,
    tick: () => backend.tick(),
    seedRow: (pk, doc, json) => void rows.set(k(pk, doc), json),
    restart() {
      backend.close();
      backend = makeApi();
    },
    flush: () => backend.flush(),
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
      return scoped.issueCliToken(RELAY_KEY, seed(email, name), email, clock.t).token as string;
    },
    async webToken(email, name) {
      return scoped.issueWebToken(RELAY_KEY, seed(email, name), email, clock.t).token as string;
    },
    close: () =>
      Promise.all(
        [apiServer, loginServer].map(
          (s) =>
            new Promise<void>((r) => {
              backend.close();
              s.closeAllConnections?.();
              s.close(() => r());
            }),
        ),
      ).then(() => undefined),
  };
}
