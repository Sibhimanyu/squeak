// Names the relay-owned partition and table key strings the relay uses, so a key is spelled once. Owns names only: no
// logic. The relay-owned partitions are never reachable through /doc or /list (parseDocPath only names channels/...).
module.exports = {
  // Partitions of the squeak_docs store.
  FEED_PK: "feed",
  HEAD_PK: "feedhead",
  FLOOR_PK: "feedfloor",
  ACCT_PONDS_PK: "acctponds",
  AVATAR_PK: "avatars",
  NAMES_PK: "names",
  AVATAR_RATE_PK: "avatar-writes",
  ZOHO_PK: "zoho-photo",
  DEVREQ_RATE_PK: "devreq-rate",
  PONDDEV_RATE_PK: "ponddev-rate",
  SEEN_PK: "macseen",
  ASK_PK: "macask",
  INVITE_PREVIEW_PK: "invite-preview",
  INVITE_MAIL_PK: "invite-mail",
  INVITE_MAIL_STATE_PK: "invite-mail-state",
  COUNTER_PK: "roombytes",
  MACLINKS_PK: "maclinks",
  /** `idem/<sha256(scope)>`: the first answer of an unsealed creating request, kept 24 h (21.6c). */
  IDEMPOTENCY_PK: "idem",
  /** `upkeep/<job>`: where the scheduled upkeep (squeak_upkeep) keeps its place between runs. */
  UPKEEP_PK: "upkeep",
  // Tenant tables (tenants.js).
  MAC_KEYS: "mac-keys",
  MAC_OWNERS: "mac-owners",
  CHANNEL_OWNERS: "channel-owners",
  USAGE: "usage",
  CLIQ_TOKENS: "cliq-tokens",
  HIST_TOKENS: "hist-tokens",
  HIST_USAGE: "hist-usage",
  // "Connect Squeak" (cliq-links.js): tickets, links waiting for the Cliq-side Yes, links, an account's link index, its audit.
  CLIQ_NONCES_PK: "cliq-link-nonces",
  CLIQ_PENDING_PK: "cliq-links-pending",
  CLIQ_LINKS_PK: "cliq-links",
  CLIQ_USER_LINKS_PK: "cliq-user-links",
  CLIQ_AUDIT_PK: "cliq-audit",
  /** `channels/<channel>/<kind>`: the partition of one kind in a channel. */
  kindPk: (channel, kind) => `channels/${channel}/${kind}`,
  /** `revoked/<pondId>`: a Pond's revoked tokens. */
  revokedPk: (pondId) => `revoked/${pondId}`,
};
