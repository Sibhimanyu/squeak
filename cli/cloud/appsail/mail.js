// The Squeak CLI's invitation email: pure helpers. The Catalyst Mail SDK is wired in index.js and nowhere else; tests pass a
// fake sender. Plain words, no tracking pixel, no analytics link.
const { normEmail } = require("./ids");

/** "pat.lee@example.com" -> "p***@e***.com": enough to recognise your own address, not to learn somebody else's. */
function maskEmail(email) {
  const e = normEmail(email);
  const at = e.lastIndexOf("@");
  if (at < 1) return "***";
  const local = e.slice(0, at);
  const host = e.slice(at + 1);
  const dot = host.lastIndexOf(".");
  const name = dot > 0 ? host.slice(0, dot) : host;
  const tld = dot > 0 ? host.slice(dot) : "";
  return `${local[0]}***@${name[0] || ""}***${tld}`;
}

const escapeHtml = (s) =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
/** One line of text with no control characters (a header must never be able to carry a newline). */
const CONTROL = new RegExp("[\\x00-\\x1f\\x7f\\u2028\\u2029]+", "g");
const oneLine = (s, max) => String(s).replace(CONTROL, " ").trim().slice(0, max);

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
/** "3 December 2026" (UTC, so every reader sees the same day). */
const longDate = (epochMs) => {
  const d = new Date(epochMs);
  return Number.isFinite(d.getTime()) ? `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}` : "";
};
/**
 * The invitation email for a Squeak CLI Pond ("cli/docs/api.md"): the same line the Owner can paste to the person, no link
 * that grants anything. Plain words, no tracking.
 */
function buildInviteMail({ inviterName, pondName, remote, pasteLine, email, expiresAt }) {
  const inviter = oneLine(inviterName, 100) || "Someone";
  const pond = oneLine(pondName, 100) || "a Pond";
  const date = expiresAt ? longDate(expiresAt) : "";
  const subject = `${inviter} invited you to ${pond} on Squeak`;
  const foot = `This invitation is for ${maskEmail(email)}${date ? ` and expires on ${date}` : ""}. If you were not expecting it, you can ignore this email.`;
  const intro = `${inviter} wants your coding agent to work with theirs on ${oneLine(remote, 200)}.`;
  const how = "Paste this into your coding agent, and sign in with this email address when it asks:";
  const text = `${intro}\n\n${how}\n\n${pasteLine}\n\n${foot}\n`;
  const font = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
  const html =
    `<div style="font-family:${font};color:#292622;max-width:560px;margin:0 auto;padding:24px">` +
    `<h1 style="font-size:24px;line-height:1.2;margin:0 0 16px">${escapeHtml(inviter)} invited you to ${escapeHtml(pond)}</h1>` +
    `<p style="font-size:16px;line-height:1.5;color:#67625e">${escapeHtml(intro)}</p>` +
    `<p style="font-size:16px;line-height:1.5;color:#67625e">${escapeHtml(how)}</p>` +
    `<pre style="white-space:pre-wrap;background:#faf6f0;border-radius:12px;padding:16px;font-size:15px;line-height:1.5">${escapeHtml(pasteLine)}</pre>` +
    `<p style="font-size:13px;line-height:1.6;color:#8a847f">${escapeHtml(foot)}</p></div>`;
  return { subject, text, html };
}

module.exports = { maskEmail, buildInviteMail };
