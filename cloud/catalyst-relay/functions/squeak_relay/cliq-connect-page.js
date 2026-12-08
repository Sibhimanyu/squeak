// The "Connect Squeak" pages (a person opening the link a Cliq card carried). Plain HTML, no script, no third party: the
// Cliq user's name and organisation lead the confirm screen in large type, because the one thing that stops a forwarded link
// from linking a stranger's Cliq to the wrong account is the person reading whose account it is.
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const PAGE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
};

const shell = (title, body) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(
    title,
  )}</title><style>body{font:16px/1.5 -apple-system,system-ui,sans-serif;margin:0;background:#faf8f4;color:#1c1b19;display:grid;place-items:center;min-height:100vh}main{max-width:30rem;padding:2rem}h1{font-size:1.15rem;font-weight:600;margin:0 0 1rem}.who{font-size:2rem;line-height:1.2;font-weight:700;margin:.25rem 0}.org{font-size:1.1rem;color:#5b5750;margin:0 0 1.25rem}.warn{background:#fff3d6;border-radius:8px;padding:.75rem 1rem;margin:1rem 0}.row{display:flex;gap:.75rem;margin-top:1.5rem}button{font:inherit;padding:.6rem 1.2rem;border-radius:8px;border:1px solid #c9c4ba;background:#fff;cursor:pointer}button.go{background:#1c1b19;color:#fff;border-color:#1c1b19}small{color:#5b5750}</style></head><body><main>${body}</main></body></html>`;

/** The confirm screen. `csrf` is bound to the signed-in session and this ticket. */
function confirmPage({ name, orgId, email, nonce, csrf, action }) {
  return shell(
    "Connect Squeak",
    `<h1>Connect Squeak to this Cliq account?</h1>
<p class="who">${esc(name || "A Cliq user")}</p>
<p class="org">Zoho organisation ${esc(orgId)}</p>
<div class="warn"><strong>Only continue if this is your own Cliq account.</strong> If someone sent you this link, close this page.</div>
<p>It will be linked to your Squeak account <strong>${esc(email)}</strong>. Squeak then asks you in Cliq to say yes.</p>
<form method="post" action="${esc(action)}"><input type="hidden" name="t" value="${esc(nonce)}"><input type="hidden" name="csrf" value="${esc(
      csrf,
    )}"><div class="row"><button class="go" name="do" value="link">Link</button><button name="do" value="cancel">Cancel</button></div></form>`,
  );
}

const messagePage = (title, line) => shell(title, `<h1>${esc(title)}</h1><p>${esc(line)}</p>`);

module.exports = {
  PAGE_HEADERS,
  confirmPage,
  expiredPage: () => messagePage("Link expired", "Tap Connect again in Cliq."),
  doneLinkPage: () =>
    messagePage("Now answer in Cliq", "Squeak is asking you in Cliq whether this was you. Say yes there to finish."),
  cancelledPage: () => messagePage("Cancelled", "Nothing was linked."),
  signinFailedPage: () => messagePage("Could not sign in", "Open the link from Cliq again."),
  busyPage: () => messagePage("Busy", "Squeak could not check who you are just now. Try the link again in a moment."),
};
