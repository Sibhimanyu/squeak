// How the SDK wiring gets its Catalyst app (index.js). No SDK is required here, so tests can use fakes.

/**
 * The project-scoped (admin) app for this request's x-zc-* headers. The default app takes its scope from the caller: a signed-in
 * browser (the approve page after hosted login) makes it a user app, and NoSQL then acts as that user, who has no grant on
 * squeak_docs: "401 No privileges to perform this action". The backend decides who may do what itself (handler.js), so the
 * store and mail run as admin. Only the signed-in-user lookup stays on the request's own app.
 */
const adminAppOf = (zcAuth, req) => zcAuth.init(req, { type: "auto", appName: "squeak-admin", scope: "admin" });

module.exports = { adminAppOf };
