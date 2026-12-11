// squeak_cli: the login function (Catalyst Advanced I/O, Node): the two routes that need Catalyst's hosted login and the browser's
// session cookie, which only exists on a function origin (cli/docs/adr/0003-catalyst-usage.md). The API itself runs on AppSail
// (cli/cloud/appsail). This function holds no state and makes no storage call. The Catalyst SDK is wired here and nowhere else.
const { zcAuth, UserManagement } = require("@zcatalyst/auth");
const { CONSTANTS } = require("@zcatalyst/utils");
const { createLoginFunction } = require("./handler");
const { createBridge } = require("./bridge");
const { withRetry, isTransient, busyError } = require("./retry");

/**
 * The signed-in Catalyst user of this request (Hosted login's cookie), or null. Unverified against a real deploy: the SDK's
 * `getCurrentUser` shape (user_id, email_id, first_name, last_name per its typings).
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

/** An env value that was really provided: the committed placeholder counts as unset. */
const set = (v) => (v && v !== "REPLACED_AT_DEPLOY" ? v : undefined);

async function handleRequest(req, res, publicPath) {
  const app = await zcAuth.init(req);
  const handle = createLoginFunction({
    key: set(process.env.SQUEAK_CLI_KEY),
    // A public URL is transport configuration: the Catalyst gateway removes the function prefix from req.url.
    publicPath,
    publicUrl: set(process.env.SQUEAK_CLI_PUBLIC_URL),
    logoutBase: set(process.env.SQUEAK_CLI_LOGOUT_URL),
    handoffPath: `${publicPath}/account/handoff`,
    bridge: createBridge({
      apiUrl: set(process.env.SQUEAK_CLI_API_URL),
      key: set(process.env.SQUEAK_CLI_KEY),
      now: Date.now,
    }),
    webOrigins: (set(process.env.SQUEAK_CLI_WEB_ORIGIN) || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    currentUser: currentUserOf(req, app),
    log: (...a) => console.error(...a),
  });
  return handle(req, res);
}

module.exports = (req, res) => handleRequest(req, res, "/server/squeak_cli");
