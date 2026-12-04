// squeak_relay: the Catalyst function entry (Advanced I/O, Node). The Catalyst SDK is wired here and nowhere else;
// handler.js holds the behaviour and is tested with fakes (cloud/catalyst-relay/test).
const { zcAuth, UserManagement } = require("@zcatalyst/auth");
const { DataStreams } = require("@zcatalyst/datastreams");
const { pondStreamName } = require("./scoped");
const { NoSQL, NoSQLItem, NoSQLEnum, NoSQLMarshall } = require("@zcatalyst/nosql");
const { Mail } = require("@zcatalyst/mail");
const { createRelay } = require("./handler");
const { createChannelsCache } = require("./channels-cache");
const { Datastore } = require("@zcatalyst/datastore");
const { Stratus } = require("@zcatalyst/stratus");
const { Cache } = require("@zcatalyst/cache");
const { createCatalystCache } = require("./cache-catalyst");
const { createPeople } = require("./people");
const { createStratusBucket } = require("./blob-stratus");
const { appGetter, adminAppOf } = require("./app-access");
const { createLiveNotices, withRemovalNotice, LIVE_CHANNEL } = require("./live-notice");
const { createDataStoreTables } = require("./people-datastore");
const peopleSchema = require("./people-schema.json");
const { createGate, withRetry, isTransient, busyError } = require("./retry");

/** Every SDK call of this instance goes through one gate: capped in flight, transient failures (Catalyst 429s) retried (retry.js). */
const gate = createGate();

const TABLE = "squeak_docs";
const CHANNEL_NAME = "squeak_notice";

/** Warm-instance caches for the hosted relay's usage counters and channel owners (handler.js, tenants.js). */
const usageCache = new Map();
const ownerCache = new Map();
/** When each Mac's seenAt last reached NoSQL from this instance (short-lived.js). */
const seenFloor = new Map();
const posInt = (v) => (Number(v) > 0 ? Math.floor(Number(v)) : undefined);

const keysOf = (pk, doc) => new NoSQLItem().addString("pk", pk).addString("doc", doc);

function storeFor(appOrGetter) {
  // Built at the first call (appGetter): a missing credential fails that call, never the request's wiring.
  const getApp = appGetter(appOrGetter);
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

/** Module level: survives across requests on a warm instance (the app handle is per request, so the list call reads the latest). */
let latestStreams = null;
const channels = createChannelsCache({ list: () => latestStreams.getAllChannels() });

function streamsFor(app) {
  const streams = new DataStreams(app);
  latestStreams = streams;
  return {
    channelId: () => channels.idOf(CHANNEL_NAME),
    publish: (id, text) => streams.publishData(id, text),
    // A pond's own channel for web guests (scoped.js). Found by name; creating it is not wired here (unverified against
    // the SDK), so until the owner makes it in the console /pond-stream answers 503. Cached with the channel list.
    pondChannelId: (pondId) => channels.idOf(pondStreamName(pondId)),
    // The internal channel only the squeak-live instances subscribe to (cloud/catalyst-relay/live); made in the console.
    liveChannelId: () => channels.idOf(LIVE_CHANNEL),
    token: (id, name) => streams.getTokenPair(id, { connectionName: name }),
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

const { CONSTANTS } = require("@zcatalyst/utils");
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
 * Invitation email through Catalyst Mail (docs/cloud-layer.md, "Invite email"). The sender address is SQUEAK_MAIL_FROM, an
 * address verified in the console under Cloud Scale > Mail; unset (or the committed placeholder) means no mail is sent.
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

/**
 * The people tables (docs/cloud-layer.md, "People data"): always wired. `new Datastore(app).table(name)` and `.executeZCQLQuery(sql)`.
 */
const peopleFor = (appOrGetter, { removalNotice = true } = {}) => {
  // Datastore does ZCQL itself (`executeZCQLQuery`); @zcatalyst/zcql@0.0.2 nests its own @zcatalyst/auth, so any app from ours fails its
  // `instanceof` check with INVALID_PROJECT_CREDENTIALS (found live 2026-11-27). The SDK objects are built per call, from the app at
  // that moment, so a missing credential fails one call and never the whole request.
  const getApp = appGetter(appOrGetter);
  const datastore = () => new Datastore(getApp());
  const sdk = {
    table: (name) =>
      new Proxy(
        {},
        {
          get:
            (_, method) =>
            (...args) =>
              gate.run(() =>
                datastore()
                  .table(name)
                  [method](...args),
              ),
        },
      ),
    zcql: (q) => gate.run(() => datastore().executeZCQLQuery(q)),
  };
  const people = createPeople({ tables: createDataStoreTables(sdk, peopleSchema) });
  // A removal closes the person's live subscriptions to the Pond at once (live-notice.js); only the relay publishes.
  if (!removalNotice) return people;
  return withRemovalNotice(
    people,
    createLiveNotices(streamsFor(getApp()), (s) => console.error(s)),
  );
};

/**
 * The Stratus bucket for pictures and files (blobs.js): wired only when SQUEAK_BLOB_BUCKET names one, so a relay deployed before the
 * owner made the bucket answers every /blob call with 503 and nothing else changes. UNMEASURED live: `new Stratus(app).bucket(name)`
 * per the @zcatalyst typings.
 */
const blobBucketFor = (appOrGetter) => {
  const name = process.env.SQUEAK_BLOB_BUCKET;
  if (!name) return undefined;
  // The package's `Stratus` is its admin client: a bucket reads and writes with a signed URL only when the app is admin-scoped.
  // Built per call so a bad bucket name or credential fails that /blob call, not every request.
  const getApp = appGetter(appOrGetter);
  const bucket = () => new Stratus(getApp()).bucket(name);
  return createStratusBucket(
    new Proxy(
      {},
      {
        get:
          (_, method) =>
          (...args) =>
            bucket()[method](...args),
      },
    ),
  );
};

/**
 * The Cache segment for short-lived state (short-lived.js): wired only when SQUEAK_CACHE_SEGMENT names a segment id, so a relay
 * deployed before the owner made it keeps everything in NoSQL. UNMEASURED live: `new Cache(app).segment(id)` per the typings.
 */
const cacheFor = (appOrGetter) => {
  const id = process.env.SQUEAK_CACHE_SEGMENT;
  if (!id) return undefined;
  const getApp = appGetter(appOrGetter);
  const segment = () => new Cache(getApp()).segment(id);
  return createCatalystCache(
    new Proxy(
      {},
      {
        get:
          (_, method) =>
          (...args) =>
            segment()[method](...args),
      },
    ),
  );
};

/** An env value that was really provided: the committed placeholder counts as unset. */
const set = (v) => (v && v !== "REPLACED_AT_DEPLOY" ? v : undefined);

async function handleRequest(req, res, handoffPath) {
  const app = await zcAuth.init(req);
  // People tables and blobs act as the project, not as whoever is signed in (adminAppOf).
  const admin = await adminAppOf(zcAuth, req).catch(() => app);
  const handle = createRelay({
    key: process.env.RELAY_KEY,
    // A public URL is transport configuration: the Catalyst gateway removes the function prefix from req.url.
    handoffPath,
    cliqKey: process.env.CLIQ_KEY,
    store: storeFor(app),
    streams: streamsFor(app),
    mail: mailerFor(app),
    people: peopleFor(admin),
    blobBucket: blobBucketFor(admin),
    cache: cacheFor(admin),
    seenFloor,
    minMacVersion: process.env.SQUEAK_MIN_MAC_VERSION,
    // AppSail: no Catalyst user, ever (signing in is the function's job); the account-token routes still verify their own signature.
    currentUser: process.env.SQUEAK_NO_CATALYST_USER === "1" ? async () => null : currentUserOf(req, app),
    zoho: {
      clientId: set(process.env.SQUEAK_ZOHO_CLIENT_ID),
      clientSecret: set(process.env.SQUEAK_ZOHO_CLIENT_SECRET),
      accounts: process.env.SQUEAK_ZOHO_ACCOUNTS || "https://accounts.zoho.in",
      redirectUri: process.env.SQUEAK_ZOHO_REDIRECT_URI,
    },
    signin: process.env.GUEST_SIGNIN === "required" ? "required" : undefined,
    limits: {
      requests: posInt(process.env.SQUEAK_RELAY_DAILY_REQUESTS),
      bytes: posInt(process.env.SQUEAK_RELAY_DAILY_BYTES),
    },
    quotaBatch: posInt(process.env.SQUEAK_RELAY_QUOTA_BATCH) ?? 10,
    hosted: process.env.SQUEAK_RELAY_HOSTED === "1",
    sharedNotice: process.env.SQUEAK_RELAY_SHARED_NOTICE !== "off",
    usageCache,
    ownerCache,
    log: (s) => console.error(s),
  });
  return handle(req, res);
}

module.exports = (req, res) => handleRequest(req, res, "/server/squeak_relay/account/handoff");
module.exports.appSail = (req, res) => handleRequest(req, res, "/account/handoff");

// The live service (cloud/catalyst-relay/live) reuses this wiring for the store and the people tables.
module.exports.storeFor = storeFor;
module.exports.peopleFor = peopleFor;
module.exports.blobBucketFor = blobBucketFor;
module.exports.cacheFor = cacheFor;
