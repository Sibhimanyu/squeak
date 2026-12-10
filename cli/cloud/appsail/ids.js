// Shapes the CLI backend shares: the strict deliverable address check and the address normaliser.

/** The stricter deliverable address check the invitation mail uses. */
const EMAIL_STRICT =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

/** Trim and lower-case an address; null and undefined give "". */
const normEmail = (e) =>
  String(e ?? "")
    .trim()
    .toLowerCase();

module.exports = { EMAIL_STRICT, normEmail };
