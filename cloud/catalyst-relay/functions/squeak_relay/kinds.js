// The relay's kind sets, read from kinds.json and the generated kind-tags.json (scripts/gen-relay-wire.ts). Owns nothing
// by hand: never write a kind list in another file, add a tag in src/shared/pond-wire.ts and regenerate.
const KIND_LIST = require("./kinds.json");
const TAGS = require("./kind-tags.json");

const tagged = (tag) => {
  const kinds = TAGS[tag];
  for (const k of kinds) if (!KIND_LIST.includes(k)) throw new Error(`kind-tags.json: ${tag} names unknown kind ${k}`);
  return new Set(kinds);
};

/** Every kind a channel may hold. */
const ALL_KINDS = new Set(KIND_LIST);
/** Kinds stamped into the Pond feed. */
const FEED_KINDS = tagged("feed");
/** Kinds of the Mac's own channel that are stamped into that channel's change feed (metadata only) and announced on `squeak-live`. */
const CHANNEL_FEED_KINDS = tagged("channel-feed");
/** Kinds that belong to Ponds; every other kind is the iPhone's, the voice add-on's or history. */
const POND_KINDS = tagged("pond");
/** What a guest's pond token may write. */
const WRITE_SCOPE_KINDS = tagged("write-scope");
/** Kinds no pond token may touch. */
const RELAY_OWNED_KINDS = tagged("relay-owned");
/** The Room's posts (blob references, the Room byte cap). A deliberate subset of the feed kinds. */
const ROOM_KINDS = tagged("room-content");
/** Kinds the relay key itself never PUTs. */
const NO_KEY_PUT_KINDS = tagged("no-key-put");

module.exports = {
  ALL_KINDS,
  FEED_KINDS,
  CHANNEL_FEED_KINDS,
  POND_KINDS,
  WRITE_SCOPE_KINDS,
  RELAY_OWNED_KINDS,
  ROOM_KINDS,
  NO_KEY_PUT_KINDS,
};
