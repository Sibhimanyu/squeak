// squeak-cli-api: the Squeak CLI backend as ONE long-running Node server on Catalyst AppSail (cli/docs/adr/0003-catalyst-usage.md).
// The Catalyst SDK is wired here and nowhere else; handler.js holds the behaviour and is tested with an in-memory store
// (cli/cloud/test). Run exactly one instance (AppSail max instances = 1): this process is the single writer of every Pond.
//
// UNVERIFIED against a live deploy: `catalyst.initialize(req, {scope:"admin"})` from the AppSail request's gateway headers,
// `app.nosql().table()` and `app.email().sendMail()` as in the zcatalyst-sdk-node typings; the first deploy checks /health.
const http = require("node:http");
const { zcAuth } = require("@zcatalyst/auth");
const { NoSQL, NoSQLItem, NoSQLEnum, NoSQLMarshall } = require("@zcatalyst/nosql");
const { Mail } = require("@zcatalyst/mail");
const { createCliBackend } = require("./handler");
const { isTransient } = require("./retry");

const TABLE = "squeak_docs";
const FLUSH_EVERY_MS = 60 * 1000;
const INSERT_BATCH = 25;

/** The SDK app of the most recent request: the gateway's credentials for background work (the minute's presence flush). */
let lastApp = null;
const app = () => {
  if (!lastApp) throw Object.assign(new Error("no request has arrived yet"), { transient: true });
  return lastApp;
};

const keysOf = (pk, doc) => new NoSQLItem().addString("pk", pk).addString("doc", doc);
const itemOf = (pk, doc, json) => keysOf(pk, doc).addString("data", json).addNumber("at", Date.now());

/** A missing table is a console step, not a busy moment: mark it so the API can say so (503 store_missing). */
function classify(e) {
  const status = Number((e && (e.statusCode ?? e.status ?? e.code)) || 0);
  if (status === 404 && /table/i.test(String((e && e.message) || ""))) e.storeMissing = true;
  return e;
}
const table = () => new NoSQL(app()).table(TABLE);
const call = async (fn) => {
  try {
    return await fn(table());
  } catch (e) {
    throw classify(e);
  }
};

const update = (t, pk, doc, json) =>
  t.updateItems({
    keys: keysOf(pk, doc),
    update_attributes: [
      {
        operation_type: NoSQLEnum.NoSQLUpdateOperationType.PUT,
        attribute_path: ["data"],
        update_value: NoSQLMarshall.makeString(json),
      },
    ],
  });
const fatal = (e) => isTransient(e) || e.storeMissing === true;

const query = (t, pk, limit, startKey) =>
  t.queryTable({
    key_condition: { attribute: ["pk"], operator: NoSQLEnum.NoSQLOperator.EQUALS, value: NoSQLMarshall.makeString(pk) },
    limit,
    ...(startKey ? { start_key: startKey } : {}),
  });

/** The store port handler.js wants (one call per operation in the normal case; a fallback only after a refused insert). */
const store = {
  get: (pk, doc) =>
    call(async (t) => {
      const r = await t.fetchItem({ keys: keysOf(pk, doc) });
      return r.get?.[0]?.item?.getString("data") ?? null;
    }),
  put: (pk, doc, json, exists) =>
    call(async (t) => {
      const first = exists ? () => update(t, pk, doc, json) : () => t.insertItems({ item: itemOf(pk, doc, json) });
      const second = exists ? () => t.insertItems({ item: itemOf(pk, doc, json) }) : () => update(t, pk, doc, json);
      try {
        await first();
      } catch (e) {
        if (fatal(classify(e))) throw e;
        await second();
      }
    }),
  insert: (pk, items) =>
    call(async (t) => {
      for (let i = 0; i < items.length; i += INSERT_BATCH) {
        const batch = items.slice(i, i + INSERT_BATCH);
        try {
          await t.insertItems(...batch.map((it) => ({ item: itemOf(pk, it.doc, it.json) })));
        } catch (e) {
          if (fatal(classify(e))) throw e;
          // A row is already there (a log row left by a write whose state item failed): the single writer overwrites it.
          for (const it of batch) await update(t, pk, it.doc, it.json);
        }
      }
    }),
  del: (pk, doc) => call((t) => t.deleteItems({ keys: keysOf(pk, doc) })),
  range: (pk, afterDoc, limit) =>
    call(async (t) => {
      const rows = [];
      let startKey = afterDoc ? keysOf(pk, afterDoc) : undefined;
      for (let page = 0; page < 20 && rows.length < limit; page++) {
        const r = await query(t, pk, Math.min(limit - rows.length + (startKey ? 1 : 0), 100), startKey);
        for (const d of r.get ?? []) {
          const doc = d.item?.getString("doc");
          const json = d.item?.getString("data");
          if (doc && json && (!afterDoc || doc > afterDoc)) rows.push({ doc, json });
        }
        startKey = r.next_token ?? r.start_key;
        if (!startKey) break;
      }
      return rows.slice(0, limit);
    }),
  probe: () => call((t) => query(t, "squeak/probe", 1)),
};

/** An env value that was really provided: the committed placeholder counts as unset. */
const set = (v) => (v && v !== "REPLACED_AT_DEPLOY" ? v : undefined);

const mailFrom = set(process.env.SQUEAK_MAIL_FROM);
const mail = mailFrom
  ? {
      send: ({ to, subject, html }) =>
        new Mail(app()).sendMail({
          from_email: mailFrom,
          to_email: [to],
          subject,
          content: html,
          html_mode: true,
          display_name: "Squeak",
        }),
    }
  : undefined;

const handle = createCliBackend({
  key: set(process.env.SQUEAK_CLI_KEY),
  store,
  mail,
  approveBase: set(process.env.SQUEAK_CLI_SIGNIN_URL),
  webOrigins: (set(process.env.SQUEAK_CLI_WEB_ORIGIN) || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
  apiUrl: set(process.env.SQUEAK_CLI_API_URL),
  // Catalyst answers CORS from the project's Authorized Domains; a second header from here would make the browser refuse.
  // Set SQUEAK_CLI_CORS=1 only if the gateway turns out not to answer the preflight for AppSail.
  cors: process.env.SQUEAK_CLI_CORS === "1",
  log: (...a) => console.error(...a),
});

const server = http.createServer(async (req, res) => {
  try {
    lastApp = await zcAuth.init(req, { type: "auto", appName: "squeak-admin", scope: "admin" });
  } catch (e) {
    console.error(`sdk init failed: ${String((e && e.message) || e).slice(0, 160)}`);
  }
  void handle(req, res);
});
// A long-poll holds a request open for up to 50 seconds: no server-side request timeout.
server.requestTimeout = 0;
server.headersTimeout = 65 * 1000;
server.keepAliveTimeout = 65 * 1000;

const flushTimer = setInterval(() => void handle.flush({ everyMs: FLUSH_EVERY_MS }), FLUSH_EVERY_MS);
flushTimer.unref();
// The Cliq mirror's catch-up: due retries, a ping while a handler is out of date, a missed event.
const cliqTimer = setInterval(() => void handle.tick(), 5 * 1000);
cliqTimer.unref();

process.on("SIGTERM", () => {
  handle.close();
  void handle.flush({ everyMs: 0 }).finally(() => server.close(() => process.exit(0)));
});

server.listen(Number(process.env.X_ZOHO_CATALYST_LISTEN_PORT) || 9000, () => console.error("squeak-cli-api listening"));
