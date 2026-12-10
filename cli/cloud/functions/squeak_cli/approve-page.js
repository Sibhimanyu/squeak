// The two plain pages of the CLI sign-in, after Catalyst's own hosted login. Browser defaults only: no styling, no script.
const escapeHtml = (s) =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const page = (title, body) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title></head><body>${body}</body></html>`;

/** "Sign in the Squeak CLI with code ABCD-EFGH?" and one Approve button (a plain form post). */
const confirmPage = ({ code, request, token }) =>
  page(
    "Sign in the Squeak CLI",
    `<h1>Sign in the Squeak CLI with code ${escapeHtml(code)}?</h1><p>Only approve it if this is the code in your terminal.</p>` +
      `<form method="post"><input type="hidden" name="request" value="${escapeHtml(request)}"><input type="hidden" name="token" value="${escapeHtml(token)}"><button type="submit">Approve</button></form>`,
  );

const messagePage = (text) => page("Squeak CLI", `<p>${escapeHtml(text)}</p>`);

module.exports = { confirmPage, messagePage };
