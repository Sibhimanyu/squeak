import { createHmac, timingSafeEqual } from "node:crypto";

import type { ChannelDoc } from "../cloud/store.js";
import { logger } from "../utils/logger.js";

/**
 * One thing done in Cliq, written by one of the bot's Deluge handlers
 * (docs/cliq.md): a message typed to the bot, a button tapped, a reply form
 * sent. `msgid` is the card it acted on, when there is one.
 */
export interface CliqInboxRecord {
  id: string;
  kind: "message" | "button" | "reply" | "room" | "joined" | "result" | "op-seen" | "unknown";
  arg: string;
  msgid: string | null;
  body: string;
  userId: string;
  /** Which pasted piece wrote this record (`message`, `squeakbutton`, `squeakreply`, `participation`, `incoming`). Older handlers send none. */
  src?: string;
  /** The sender's email and surname, when the Message handler carries them (setup shows who spoke; never trusted alone). */
  email?: string;
  lastName?: string;
  /** The sender's Zoho organisation and name, when the handler carries them (a message to the bot, a channel message). */
  orgId?: string;
  name?: string;
  sentAt: number | null;
  /** `room`: a message in a mirrored channel (the Participation handler, docs/cliq.md). Ids are in `canonicalMessageId` form. */
  room?: {
    chatId: string;
    channelId: string;
    orgId: string;
    name: string;
    messageId: string;
    replyToId: string | null;
    /** `thread` when the message is inside a Cliq thread (then `chatId` is the thread's chat, `parentChatId` the channel's). */
    /** `edited` or `deleted` for a message heard before (the Participation handler's message_edited / message_deleted). */
    action?: string;
    chatType?: string;
    parentChatId?: string;
    /** The channel message a thread was opened on, when the Participation handler says (a handler that predates it sends none). */
    parentMessageId?: string;
    /** A thread's title: the text of the message it was opened on (clipped). */
    title?: string;
    /** The Participation handler cut a very long message (the first 4000 characters are in `body`). */
    truncated?: true;
  };
  /** `joined`: carries `room.chatId` and `room.channelId` only (the bot was added to a channel). */
  /** `result`: the command a bridge result answers (the Incoming Webhook handler's relay fallback). */
  cmdId?: string;
  /** `op-seen`: the name of a Participation operation Squeak does not act on (a probe: does Cliq send reaction events?). */
  operation?: string;
  /** The Incoming Webhook handler's version (`CLIQ_INCOMING_VERSION`); older handlers send none. */
  v?: number;
}

/**
 * The version of the Deluge piece that wrote a record. Incoming Webhook records carry `v`. The Button and Reply
 * functions (`squeakbutton`, `squeakreply`) did not before v4, so a record without `v` that carries `orgid` (added in
 * v4) is v4 and one without is older (0).
 * NOTE: the next Deluge change should add an explicit `v` to the squeakbutton/squeakreply records; then this fallback
 * can go.
 */
export function pieceVersionOf(record: Pick<CliqInboxRecord, "v" | "orgId">): number {
  if (record.v !== undefined) return record.v;
  return record.orgId ? 4 : 0;
}

/**
 * Cliq spells one message id three ways: `1790492118179%2033850494115` from
 * the post API, a space once that is decoded, and `1606715211110_614577765734`
 * in handler payloads. Keyed on the digits alone, all three are one card.
 */
export function canonicalMessageId(raw: string | null | undefined): string | null {
  if (!raw) {
    return null;
  }
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    // Not percent-encoded after all.
  }
  const parts = decoded.split(/\D+/).filter(Boolean);
  return parts.length > 0 ? parts.join("_") : null;
}

/**
 * The inverse of `canonicalMessageId`, for every id that leaves Squeak toward Cliq: Cliq's own id is `a b` (a space;
 * `a%20b` only once it sits in a URL). The stored `a_b` form is Squeak's key and Cliq does not know it, so a thread
 * parent or an edit sent in it lands top-level or not at all. JSON bodies and bridge commands carry the raw form;
 * a URL gets `encodeURIComponent` of it where the URL is built. A chat id (`CT_...`) is not a message id: leave it alone.
 */
export function cliqWireId(canonical: string): string {
  const parts = canonical.split(/\D+/).filter(Boolean);
  return parts.length > 0 ? parts.join(" ") : canonical;
}

/** What the handlers sign: `zoho.encryption.hmacsha256(secret, box, "hex")`. */
export function signCliqBox(secret: string, box: string): string {
  return createHmac("sha256", secret).update(box, "utf8").digest("hex");
}

/** The calls the relay needs: `RtdbRest` or the Catalyst `CloudStore` in real use. */
export interface RelayStore {
  list(collection: string): Promise<Array<{ id: string; doc: ChannelDoc }>>;
  delete(path: string): Promise<void>;
  watch?(path: string, onChange: () => void, options?: { onError?: (error: Error) => void }): () => void;
}

/** Ids of records read from the Firebase inbox a Catalyst Mac still reads during the switch. */
const FIREBASE = "firebase~";

/** Signatures already acted on, so a copied record cannot run twice. */
export interface SeenSignatures {
  hasSeenCliqSignature(sig: string): boolean;
  markCliqSignatureSeen(sig: string): void;
}

/**
 * The Mac's side of the Cliq relay. On Catalyst the handlers PUT `{box, sig, at}` to the relay's `cliq` kind and this
 * lists, watches (live notice or poll) and deletes it through the daemon's cloud store; the rest of this comment is the
 * original Realtime Database design, which is kept while a Mac is still on it.
 * Zoho would not let the Mac read Cliq
 * (`oauth_app_blocked` for a Self Client on a managed org), but Cliq's
 * handlers can post out, so they write each record to
 * `cliq/<relay>/inbox` in the Firebase Realtime Database, and this reads it.
 *
 * The database is an untrusted pipe here, as it is for the phone. A record
 * counts only if its box carries a valid HMAC from the secret that lives in
 * the handlers and in Squeak's `.env`; anything else is deleted unread. The
 * channel then checks who sent it, how old it is, and which card it names.
 */
export class CliqRelayInbox {
  private readonly store: RelayStore;
  private readonly collection: string;
  /**
   * During the move to Catalyst: the Firebase inbox (`cliq/<relay>/inbox`) the bot's handlers still post to until
   * the owner pastes the new ones. Read as well as the Catalyst kind, same verification, one seen-set.
   */
  private readonly firebase: { store: RelayStore; collection: string } | null;
  private readonly secret: string;
  private readonly seen: SeenSignatures;
  /** Signatures of the records the last `list` returned, by document id. */
  private readonly pending = new Map<string, string>();

  constructor(options: {
    store: RelayStore;
    relayId: string;
    secret: string;
    seen: SeenSignatures;
    /** The relay is the Catalyst relay's `cliq` kind (channels/<relayId>/cliq), not `cliq/<relayId>/inbox`. */
    catalyst?: boolean;
    /** Catalyst only: the Firebase stores to keep reading while handlers are not yet re-pasted. */
    firebase?: { store: RelayStore } | null;
    /**
     * Told of every record deleted unread, with the reason (`bad signature`, `unreadable record`, `replayed`), so it is never
     * silent: the daemon keeps it as a dead letter. Absent: only a log line.
     */
    onDrop?: (reason: string) => void;
  }) {
    this.store = options.store;
    this.collection = options.catalyst ? `channels/${options.relayId}/cliq` : `cliq/${options.relayId}/inbox`;
    this.firebase =
      options.catalyst && options.firebase
        ? {
            store: options.firebase.store,
            collection: `cliq/${options.relayId}/inbox`,
          }
        : null;
    this.secret = options.secret;
    this.seen = options.seen;
    this.onDrop = options.onDrop ?? null;
  }

  private readonly onDrop: ((reason: string) => void) | null;

  private dropped(reason: string, line: string): null {
    logger.warn(line);
    this.onDrop?.(reason);
    return null;
  }

  async list(): Promise<CliqInboxRecord[]> {
    let primaryError: unknown = null;
    let listed: Array<{ id: string; doc: ChannelDoc }> = [];
    try {
      listed = (await this.store.list(this.collection)).map(({ id, doc }) => ({ id, doc }));
    } catch (error) {
      // Without the Firebase fallback the failure is the pass's; with it, Firebase is still read.
      if (!this.firebase) throw error;
      primaryError = error;
    }
    if (this.firebase) {
      // A Firebase that is down must not hold up Catalyst.
      let fbFailed = false;
      const fb = await this.firebase.store.list(this.firebase.collection).catch(() => {
        fbFailed = true;
        return [];
      });
      if (primaryError && fbFailed) throw primaryError;
      if (primaryError) this.warnPrimary(primaryError);
      listed.push(...fb.map(({ id, doc }) => ({ id: `${FIREBASE}${id}`, doc })));
    }
    const records: CliqInboxRecord[] = [];
    const inThisPass = new Set<string>();
    for (const { id, doc } of listed) {
      // The same record on two inboxes is one record: the first is handled, the copy is left and removed as a
      // replay once the first is claimed.
      if (typeof doc.sig === "string" && inThisPass.has(doc.sig) && this.validSig(doc)) {
        continue;
      }
      const record = this.verify(id, doc);
      if (record && doc.sig) {
        inThisPass.add(doc.sig);
      }
      if (record) {
        records.push(record);
      } else {
        await this.remove(id).catch(() => undefined);
      }
    }
    // Cliq's send order: a Mac that was offline gets its backlog oldest first. At the same time a message comes before
    // its edit or delete (an edit may carry the time of the message it changes).
    const changes = (r: CliqInboxRecord): number => (r.room?.action ? 1 : 0);
    return records.sort((a, b) => (a.sentAt ?? 0) - (b.sentAt ?? 0) || changes(a) - changes(b));
  }

  private lastPrimaryWarn = { message: "", at: 0 };

  /** The primary list failing while Firebase answers: the same failure is logged once per 10 min. */
  private warnPrimary(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    const now = Date.now();
    if (message === this.lastPrimaryWarn.message && now - this.lastPrimaryWarn.at < 10 * 60_000) return;
    this.lastPrimaryWarn = { message, at: now };
    logger.warn("cliq inbox: primary list failed; reading Firebase only", { error: message });
  }

  /**
   * Calls `onChange` when a record lands, when the store can stream (the
   * Realtime Database); null when it can only be polled. A change only wakes
   * a pass: every record is still verified as it is listed.
   */
  watch(onChange: () => void): (() => void) | null {
    const onError = (error: Error) => logger.debug("cliq relay watch dropped; reconnecting", { error: error.message });
    const stops: Array<() => void> = [];
    if (this.store.watch) stops.push(this.store.watch(this.collection, onChange, { onError }));
    if (this.firebase?.store.watch) {
      stops.push(this.firebase.store.watch(this.firebase.collection, onChange, { onError }));
    }
    if (stops.length === 0) {
      return null;
    }
    return () => stops.forEach((stop) => stop());
  }

  /** Names the inboxes this reads, for the start-up log line. */
  describe(): string {
    return this.firebase
      ? `${this.collection} (Catalyst) and ${this.firebase.collection} (Firebase, until the handlers are re-pasted)`
      : this.collection;
  }

  private validSig(doc: ChannelDoc): boolean {
    const sig = doc.sig ?? "";
    return (
      /^[0-9a-f]{64}$/.test(sig) &&
      timingSafeEqual(Buffer.from(sig, "hex"), Buffer.from(signCliqBox(this.secret, doc.box), "hex"))
    );
  }

  private remove(id: string): Promise<void> {
    if (this.firebase) {
      if (id.startsWith(FIREBASE))
        return this.firebase.store.delete(`${this.firebase.collection}/${id.slice(FIREBASE.length)}`);
    }
    return this.store.delete(`${this.collection}/${id}`);
  }

  /** Claim a record: delete it, and remember its signature so a copy is refused. */
  async delete(id: string): Promise<void> {
    await this.remove(id);
    const sig = this.pending.get(id);
    this.pending.delete(id);
    if (sig) {
      this.seen.markCliqSignatureSeen(sig);
    }
  }

  private verify(id: string, doc: ChannelDoc): CliqInboxRecord | null {
    const sig = doc.sig ?? "";
    const expected = signCliqBox(this.secret, doc.box);
    const valid = /^[0-9a-f]{64}$/.test(sig) && timingSafeEqual(Buffer.from(sig, "hex"), Buffer.from(expected, "hex"));
    if (!valid) {
      return this.dropped("bad signature", "cliq relay record with a bad signature dropped");
    }
    if (this.seen.hasSeenCliqSignature(sig)) {
      return this.dropped("replayed", "cliq relay record replayed; dropped");
    }
    let value: Record<string, unknown>;
    try {
      value = JSON.parse(doc.box) as Record<string, unknown>;
    } catch {
      return this.dropped("unreadable record", "cliq relay record that is not readable dropped");
    }
    this.pending.set(id, sig);
    const kind = asString(value.kind);
    if (kind === "op-seen") noteOperationSeen(asString(value.operation).slice(0, 60));
    const sentAt = Number(value.sentat);
    return {
      id,
      kind:
        kind === "message" ||
        kind === "button" ||
        kind === "reply" ||
        kind === "room" ||
        kind === "joined" ||
        kind === "result" ||
        kind === "op-seen"
          ? kind
          : "unknown",
      arg: asString(value.arg),
      msgid: canonicalMessageId(asString(value.msgid)),
      body: asString(value.body),
      userId: asString(value.userid),
      ...(asString(value.src) ? { src: asString(value.src) } : {}),
      ...(asString(value.email) ? { email: asString(value.email) } : {}),
      ...(asString(value.lastname) ? { lastName: asString(value.lastname) } : {}),
      ...(asString(value.orgid) ? { orgId: asString(value.orgid) } : {}),
      ...(asString(value.name) ? { name: asString(value.name) } : {}),
      sentAt: Number.isFinite(sentAt) && sentAt > 0 ? sentAt : null,
      ...(kind === "room" || kind === "joined"
        ? {
            room: {
              chatId: asString(value.chatid),
              channelId: asString(value.channelid),
              orgId: asString(value.orgid),
              name: asString(value.name),
              messageId: canonicalMessageId(asString(value.messageid)) ?? "",
              replyToId: canonicalMessageId(asString(value.replytoid)),
              ...(value.action === "edited" || value.action === "deleted" ? { action: value.action } : {}),
              chatType: asString(value.chattype),
              parentChatId: asString(value.parentchatid),
              ...(asString(value.parentmessageid)
                ? { parentMessageId: canonicalMessageId(asString(value.parentmessageid)) ?? "" }
                : {}),
              title: asString(value.title),
              ...(value.truncated === true ? { truncated: true as const } : {}),
            },
          }
        : {}),
      ...(kind === "result" ? { cmdId: asString(value.cmdid) } : {}),
      ...(kind === "op-seen" ? { operation: asString(value.operation).slice(0, 60) } : {}),
      ...(Number.isFinite(Number(value.v)) && Number(value.v) > 0 ? { v: Number(value.v) } : {}),
    };
  }
}

const operationsSeen = new Set<string>();

/** Logs a Participation operation Squeak does not act on, once per name per run. Harmless: the record changes nothing. */
function noteOperationSeen(operation: string): void {
  if (!operation || operationsSeen.has(operation)) return;
  operationsSeen.add(operation);
  logger.info("cliq participation sent an operation Squeak does not act on", { operation });
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
}
