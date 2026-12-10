// squeak_cli: the Squeak CLI backend's Catalyst function entry (Advanced I/O, Node). The Catalyst SDK is wired here and nowhere
// else; handler.js holds the behaviour and is tested with fakes (cli/cloud/test). Lifted from the app relay's wiring
// (squeak_relay/index.js), trimmed to what the CLI uses: NoSQL, Mail and the hosted-login user lookup.
const { zcAuth, UserManagement } = require("@zcatalyst/auth");
const { NoSQL, NoSQLItem, NoSQLEnum, NoSQLMarshall } = require("@zcatalyst/nosql");
const { Mail } = require("@zcatalyst/mail");
const { CONSTANTS } = require("@zcatalyst/utils");
const { createCliBackend } = require("./handler");
const { adminAppOf } = require("./app-access");
const { createGate, withRetry, isTransient, busyError } = require("./retry");

/** Every SDK call of this instance goes through one gate: capped in flight, transient failures (Catalyst 429s) retried (retry.js). */
const gate = createGate();

const TABLE = "squeak_docs";

const keysOf = (pk, doc) => new NoSQLItem().addString("pk", pk).addString("doc", doc);

function storeFor(app) {
  const getApp = () => app;
  const tableOf = () => new NoSQL(getApp()).table(TABLE);
  const table = new Proxy(
    {},
    {
      get:
        (_, method) =>
        (...args) =>
          gate.run(() => tableOf()[method](...args)),
    },
  );
  const query = (pk, limit, startKey) =>
    table.queryTable({
      key_condition: {
        attribute: ["pk"],
        operator: NoSQLEnum.NoSQLOperator.EQUALS,
        value: NoSQLMarshall.makeString(pk),
      },
      limit,
      ...(startKey ? { start_key: startKey } : {}),
    });
  return {
    async ready() {
      try {
        await query("squeak/probe", 1);
        return true;
      } catch {
        return false;
      }
    },
    async get(pk, doc) {
      const r = await table.fetchItem({ keys: keysOf(pk, doc) });
      return r.get?.[0]?.item?.getString("data") ?? null;
    },
    async put(pk, doc, json) {
      // Overwrite: insert, and when the item already exists update its attribute instead.
      try {
        await table.insertItems({ item: keysOf(pk, doc).addString("data", json).addNumber("at", Date.now()) });
      } catch {
        await table.updateItems({
          keys: keysOf(pk, doc),
          update_attributes: [
            {
              operation_type: NoSQLEnum.NoSQLUpdateOperationType.PUT,
              attribute_path: ["data"],
              update_value: NoSQLMarshall.makeString(json),
            },
          ],
        });
      }
    },
    async del(pk, doc) {
      await table.deleteItems({ keys: keysOf(pk, doc) });
    },
    // The change feed's two operations (feed.js). UNMEASURED against a live project: insertItems is assumed to refuse an
    // existing (pk, doc) key, and query results to come back ascending by sort key; the live test plan checks both.
    async claim(pk, doc, json) {
      try {
        await table.insertItems({ item: keysOf(pk, doc).addString("data", json).addNumber("at", Date.now()) });
        return true;
      } catch (e) {
        // Refused: the row is there (someone else holds this seq). Anything else is a real failure.
        if ((await table.fetchItem({ keys: keysOf(pk, doc) }).catch(() => null))?.get?.[0]?.item) return false;
        throw e;
      }
    },
    async range(pk, afterDoc, limit) {
      const rows = [];
      let startKey = afterDoc ? keysOf(pk, afterDoc) : undefined;
      for (let page = 0; page < 20 && rows.length < limit; page++) {
        const r = await query(pk, Math.min(limit - rows.length + (startKey ? 1 : 0), 100), startKey);
        for (const d of r.get ?? []) {
          const doc = d.item?.getString("doc");
          const json = d.item?.getString("data");
          if (doc && json && (!afterDoc || doc > afterDoc)) rows.push({ doc, json });
        }
        startKey = r.next_token ?? r.start_key;
        if (!startKey) break;
      }
      return rows.slice(0, limit);
    },
    async list(pk) {
      const rows = [];
      let startKey;
      for (let page = 0; page < 20; page++) {
        const r = await query(pk, 100, startKey);
        for (const d of r.get ?? []) {
          const doc = d.item?.getString("doc");
          const json = d.item?.getString("data");
          if (doc && json) rows.push({ doc, json });
        }
        startKey = r.next_token ?? r.start_key;
        if (!startKey) break;
      }
      return rows;
    },
  };
}

/**
 * The signed-in Catalyst user of this request (Hosted login's cookie), or null. The user-scope app is made lazily and any
 * failure reads as anonymous. Unverified against a real deploy: the SDK's `getCurrentUser` shape (user_id, email_id,
 * first_name, last_name per its typings).
 */
const toUser = (u) =>
  u && u.email_id && u.user_id
    ? {
        userId: String(u.user_id),
        email: String(u.email_id),
        name: `${u.first_name || ""} ${u.last_name || ""}`.trim(),
      }
    : null;
const why = (e) =>
  `${(e && e.name) || "Error"} ${(e && (e.statusCode || e.status || e.code)) || ""} ${String((e && e.message) || "").slice(0, 120)}`;

const shape = (o) => (o && typeof o === "object" ? Object.keys(o).slice(0, 10).join(",") : typeof o);
/** Catalyst's own answer for "who is signed in" through the SDK: a user, or null (nobody). Throws when the call itself fails. */
const sdkUserOf = async (app) => {
  const um = new UserManagement(app);
  const resp = await um.requester.send({
    method: CONSTANTS.REQ_METHOD.get,
    path: "/project-user/current",
    service: "baas",
    track: true,
    user: CONSTANTS.CREDENTIAL_USER.user,
  });
  const body = resp && resp.data;
  for (const c of [body && body.data, body && body.content, body, resp && resp.content]) {
    const user = toUser(c);
    if (user) return user;
  }
  console.error(`me: sdk gave no user (data.data ${body && body.data === null ? "null" : shape(body && body.data)})`);
  return null;
};

/** The same question over REST with the browser's own session cookies. Throws a transient error on 429/5xx. */
const restUserOf = async (req) => {
  const cookie = req.headers.cookie;
  if (!cookie) return null;
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  const project = req.headers["x-zc-projectid"] || process.env.CATALYST_PROJECT_ID || "53069000000381140";
  const csrf = (/(?:^|;\s*)ZD_CSRF_TOKEN=([^;]+)/.exec(cookie) || [])[1];
  const r = await fetch(`https://${host}/baas/v1/project/${project}/project-user/current`, {
    headers: { cookie, ...(csrf ? { "X-ZCSRF-TOKEN": `zd_csrparam=${csrf}` } : {}) },
  });
  if (r.status === 429 || r.status >= 500) throw Object.assign(new Error(`rest ${r.status}`), { status: r.status });
  const text = await r.text();
  let j = null;
  try {
    j = JSON.parse(text);
  } catch {
    j = null; // not JSON: no user
  }
  const user = toUser(j && j.data) || toUser(j && j.content) || toUser(j);
  if (!user)
    console.error(
      `me: rest gave no user; status ${r.status}; host ${String(host).slice(0, 80)}; keys {${shape(j)}} data ${j && j.data === null ? "null" : shape(j && j.data)}`,
    );
  return user;
};

/**
 * The signed-in app user behind this request (Hosted login cookies): a user, null when nobody is signed in, and a thrown
 * transient (busy) error when Catalyst could not answer (429, 5xx, network) after short retries (~250 ms, ~750 ms). A failed
 * lookup is never "signed out": the caller answers busy, not login.
 */
const currentUserOf = (req, app) => async () => {
  const retry = { delays: [250, 750] };
  let failure = null;
  try {
    const user = await withRetry(() => sdkUserOf(app), retry);
    if (user) return user;
  } catch (e) {
    console.error(`me: sdk lookup failed: ${why(e)}`);
    if (isTransient(e)) failure = e;
  }
  // Ask Catalyst ourselves with the browser's own session cookies (the SDK's user call came back empty or failed).
  try {
    return await withRetry(() => restUserOf(req), retry);
  } catch (e) {
    console.error(`me: lookup failed: ${why(e)}`);
    if (failure || isTransient(e)) throw busyError(e);
    return null;
  }
};

/**
 * Invitation email through Catalyst Mail. The sender address is SQUEAK_MAIL_FROM, an address verified in the console under
 * Cloud Scale > Mail; unset (or the committed placeholder) means no mail is sent.
 * Unverified against a real deploy: the SDK's `sendMail({from_email, to_email, subject, content, html_mode})`.
 */
const mailerFor = (app) => {
  const from = process.env.SQUEAK_MAIL_FROM;
  if (!from || from === "REPLACED_AT_DEPLOY") return undefined;
  return {
    send: ({ to, subject, html }) =>
      new Mail(app).sendMail({
        from_email: from,
        to_email: [to],
        subject,
        content: html,
        html_mode: true,
        display_name: "Squeak",
      }),
  };
};

/** An env value that was really provided: the committed placeholder counts as unset. */
const set = (v) => (v && v !== "REPLACED_AT_DEPLOY" ? v : undefined);

async function handleRequest(req, res, publicPath) {
  const app = await zcAuth.init(req);
  // The store and mail act as the project, not as whoever is signed in (adminAppOf).
  const admin = await adminAppOf(zcAuth, req).catch(() => app);
  const handle = createCliBackend({
    key: set(process.env.SQUEAK_CLI_KEY),
    // A public URL is transport configuration: the Catalyst gateway removes the function prefix from req.url.
    publicPath,
    handoffPath: `${publicPath}/account/handoff`,
    publicBase: set(process.env.SQUEAK_CLI_PUBLIC_URL),
    webOrigins: (set(process.env.SQUEAK_CLI_WEB_ORIGIN) || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    // Catalyst's gateway answers CORS (preflight included) from the project's CORS domain list; a second header from here would make
    // the browser refuse the answer.
    cors: false,
    store: storeFor(admin),
    mail: mailerFor(admin),
    currentUser: currentUserOf(req, app),
    log: (...a) => console.error(...a),
  });
  return handle(req, res);
}

module.exports = (req, res) => handleRequest(req, res, "/server/squeak_cli");
module.exports.storeFor = storeFor;
