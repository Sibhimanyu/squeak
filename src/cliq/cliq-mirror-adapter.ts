import { logger } from "../utils/logger.js";
import {
  PermanentRefusal,
  PostAnswerLost,
  type BatchOutcome,
  type MirrorAdapter,
  type MirrorMessage,
  type MirrorThreadRef,
} from "../mirror/mirror-types.js";
import {
  BridgeError,
  HISTORY_OP,
  MAX_BATCH_BOX_CHARS,
  MAX_BATCH_OPS,
  type BatchItem,
  type CliqBridge,
} from "./cliq-bridge.js";
import type { HandlerContract } from "./handler-contract.js";
import { cliqButtonsPayload, markdownToCliq, parseCliqWebhookUrl } from "./client.js";
import { canonicalMessageId, cliqWireId } from "./inbox.js";

/** Cliq's own cap is higher; staying under it leaves room for the markup conversion. */
const MAX_TEXT = 4000;
/** The history handler returns a text prefix and no button metadata. */
const HISTORY_TEXT_LIMIT = 500;
const HISTORY_LIMIT = 100;

interface CliqPart extends MirrorMessage {
  wireText?: string;
}

/**
 * A binding's target: where a channel is, as the two names Cliq gives it. `unique` is for posting as the bot
 * (`postToChannelAsBot`), `chatId` (CT_...) for reading and editing through the Cliq connection.
 */
export function cliqTarget(unique: string, chatId: string): string {
  return `${unique}|${chatId}`;
}

export function parseCliqTarget(target: string): { unique: string; chatId: string } {
  const at = target.indexOf("|");
  if (at <= 0 || at === target.length - 1) throw new Error("bad Cliq mirror target");
  return { unique: target.slice(0, at), chatId: target.slice(at + 1) };
}

/**
 * Knows the Owner's own posts by Cliq message id, never by text: a post as a real user is heard back like anyone's
 * message, and two messages with the same words are two messages. `own` records the id Cliq returned (canonical form).
 * An echo can beat that answer, so `begin`/`end` count the Owner posts still in flight: while any is, an Owner message
 * whose id is not known yet is not decided (the caller holds it and asks again, `cliq-mirror.ts`).
 */
export class EchoGuard {
  private inflight = 0;
  private readonly ids = new Map<string, number>();
  constructor(
    private readonly now: () => number = Date.now,
    private readonly ttlMs = 60 * 60_000,
  ) {}
  begin(): void {
    this.inflight += 1;
  }
  end(): void {
    this.inflight = Math.max(0, this.inflight - 1);
  }
  inFlight(): number {
    return this.inflight;
  }
  /** Records a message id (canonical form) Squeak itself posted. */
  own(id: string): void {
    const t = this.now();
    this.ids.set(id, t + this.ttlMs);
    if (this.ids.size > 500) for (const [k, exp] of this.ids) if (exp <= t) this.ids.delete(k);
  }
  isOwn(id: string): boolean {
    const exp = this.ids.get(id);
    return exp !== undefined && exp > this.now();
  }
}

/** Where a PeopleBook keeps what it learned (squeak.db, through `CliqStore`): survives a restart. */
export interface PeopleStorage {
  load(): Array<{ name: string; id: string }>;
  save(name: string, id: string): void;
}

export interface PeopleBookOptions {
  /** What the book remembers between runs. Absent: nothing (a fresh book is empty). */
  storage?: PeopleStorage | undefined;
  /**
   * The daemon's own people directory (the Owner by name and Cliq id, linked Members by their Squeak name): read at every
   * lookup, never copied, so a rename in Squeak is followed. Wins over what was learned from Cliq.
   */
  seed?: (() => Array<{ name: string; id: string }>) | undefined;
}

/**
 * Who in the Cliq channel can be @mentioned, by the name a Room message uses: seeded from the Squeak directory, plus
 * whoever spoke (their Cliq user id learned and kept in squeak.db, so `@Owner` still works after a restart).
 */
export class PeopleBook {
  private readonly peopleById = new Map<string, string>();
  private readonly storage: PeopleStorage | undefined;
  private readonly seed: PeopleBookOptions["seed"];
  constructor(options: PeopleBookOptions = {}) {
    this.storage = options.storage;
    this.seed = options.seed;
    for (const { name, id } of this.storage?.load() ?? []) {
      const shown = name.trim();
      if (shown && id) this.peopleById.set(id, shown);
    }
  }
  remember(name: string, cliqUserId: string): void {
    const shown = name.trim();
    if (!shown || !cliqUserId) return;
    const changed = this.peopleById.get(cliqUserId) !== shown;
    this.peopleById.set(cliqUserId, shown);
    if (!changed) return;
    try {
      this.storage?.save(shown, cliqUserId);
    } catch {
      // a book that cannot be written still works in memory
    }
  }
  private all(): Map<string, string> {
    const merged = new Map(this.peopleById);
    for (const { name, id } of this.seed?.() ?? []) {
      const shown = name.trim();
      if (shown && id) {
        merged.delete(id);
        merged.set(id, shown);
      }
    }
    return merged;
  }
  /** The name a user id was heard under (as typed), or null. */
  nameOf(cliqUserId: string): string | null {
    return this.all().get(cliqUserId) ?? null;
  }
  /** Names longest first, so "Ann Lee" is tried before "Ann". */
  names(): Array<{ name: string; id: string }> {
    const names = new Map<string, { name: string; id: string }>();
    for (const [id, name] of this.all()) names.set(name.toLowerCase(), { name, id });
    return [...names.values()].sort((a, b) => b.name.length - a.name.length);
  }
}

/**
 * `@Name` of a person Squeak has heard in the channel becomes Cliq's mention markup `{@<user id>}`. The markup is from
 * Cliq's bot-message docs and NOT yet seen working live; an unknown name stays plain `@Name`.
 */
export function applyMentions(text: string, book: PeopleBook): string {
  let out = text;
  for (const { name, id } of book.names()) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`@${escaped}(?![\\p{L}\\p{N}_])`, "giu"), `{@${id}}`);
  }
  return out;
}

export interface CliqMirrorAdapterOptions {
  /** The Owner's own posts are expected back as echoes: this remembers them. */
  echoes?: EchoGuard;
  /** Who can be @mentioned for real. */
  people?: PeopleBook;
  bridge: Pick<CliqBridge, "run" | "batch">;
  /**
   * What the pasted handlers must be and last were (handler-contract.ts). While the Incoming Webhook handler is not
   * current the mirror's lanes wait (`ready`): its queue is durable, so nothing is lost. Absent: always ready.
   */
  contract?: Pick<HandlerContract, "isCurrent" | "refresh">;
  /**
   * Posts straight to Cliq's REST API as the bot (the bot's webhook token authorizes it), which answers with the message
   * id at once: no relay record to wait for. The relay bridge is the way for everything else (a post as the Owner, a
   * batch, an edit) and the fallback when the token is refused. Absent: every post goes through the bridge.
   */
  direct?: {
    webhookUrl: string;
    botName: string;
    fetch?: typeof fetch;
    timeoutMs?: number;
    /** The Cliq function a card's buttons run (`squeakbutton`, with the owner's email). Absent: cards go without buttons. */
    buttonFunction?: { name: string; owner: string };
  };
  buttonFunction?: { name: string; owner: string };
  /** The picture a Duck or person line carries when it has none: one public https image. Absent: the bot's own. */
  defaultImage?: string;
}

/**
 * The Room mirror's Cliq side. Chat lines go out as the Duck's (or person's) own name and picture, once, never edited.
 * A milestone card goes out as the bot itself and is edited in place (an edit cannot keep a custom sender). Every post
 * is answered with its id by Cliq's REST API (`sync_message`); a post whose answer is lost is recorded without an id and
 * found again by the delivery check (ADR 0017), never guessed from the channel's last messages.
 */
export class CliqMirrorAdapter implements MirrorAdapter {
  readonly platform = "cliq";
  readonly capabilities = { edit: true, customSender: true, threads: true } as const;
  constructor(private readonly o: CliqMirrorAdapterOptions) {}

  /** False while the Incoming Webhook handler is not the current one: the lanes wait, their queue is kept. */
  ready(): boolean {
    this.o.contract?.refresh();
    return this.o.contract?.isCurrent("incoming") ?? true;
  }

  /** Several posts in one handler run (`postBatch`). A post as the Owner goes alone: it has its own fallback and echo guard. */
  readonly batch = {
    limit: MAX_BATCH_OPS,
    accepts: (msg: MirrorMessage): boolean => !(msg.sender.kind !== "room" && msg.sender.self === true),
    send: (target: string, msgs: MirrorMessage[]): Promise<BatchOutcome[]> => this.postBatch(target, msgs),
  };

  private wireText(msg: MirrorMessage): string {
    const prepared = (msg as CliqPart).wireText;
    if (prepared !== undefined) return prepared;
    const rendered = markdownToCliq(msg.text);
    return this.o.people ? applyMentions(rendered, this.o.people) : rendered;
  }

  split(msg: MirrorMessage): MirrorMessage[] {
    return splitForCliq(this.wireText(msg)).map((wireText, index) => {
      const part: CliqPart = { ...msg, text: wireText, wireText };
      if (index > 0) delete part.buttons;
      return part;
    });
  }

  /** Direct callers receive the first id. The Room outbox calls this once per prepared part and records every id. */
  async post(target: string, msg: MirrorMessage): Promise<string | null> {
    if ((msg as CliqPart).wireText !== undefined) return this.postPart(target, msg, this.wireText(msg));
    const [first, ...rest] = this.split(msg);
    if (!first) return null;
    const id = await this.postPart(target, first, this.wireText(first));
    for (const part of rest) await this.postPart(target, part, this.wireText(part));
    return id;
  }

  private buttons(msg: MirrorMessage): ReturnType<typeof cliqButtonsPayload> | undefined {
    const fn = this.o.buttonFunction ?? this.o.direct?.buttonFunction;
    if (!msg.buttons || (msg.buttons.length && !fn)) return undefined;
    return cliqButtonsPayload(msg.buttons.map((b) => ({ ...b, function: fn! })));
  }

  /** What one post sends to the handler: the channel, the text, and who it speaks as, all strings. */
  private prepare(target: string, msg: MirrorMessage, text: string) {
    const { unique, chatId } = parseCliqTarget(target);
    // The core sends a `room` sender for a card (and for Squeak's own lines): the bot's own identity, no override.
    const card = msg.sender.kind === "room";
    const image = msg.sender.avatarUrl ?? this.o.defaultImage ?? "";
    const named = { name: msg.sender.name, ...(image ? { image } : {}) };
    // The Owner speaks as themselves: the connection posts with no bot at all (their real Cliq identity).
    const self = !card && msg.sender.self === true;
    // As the Owner the Deluge sends no bot sender; the name and image only reach its thread fallback (a bot post
    // under the Owner's name).
    const who: Record<string, string> = card ? {} : self ? { asUser: "1", ...named } : named;
    const thread = msg.thread;
    const replyTo = msg.replyToExternalId ? cliqWireId(msg.replyToExternalId) : undefined;
    const buttons = this.buttons(msg);
    const fields: Record<string, string> = {
      channel: unique,
      chat: chatId,
      text,
      ...(thread ? { thread: cliqWireId(thread.rootExternalId) } : {}),
      ...(thread?.chatId ? { threadChat: thread.chatId } : {}),
      ...(buttons ? { buttons: JSON.stringify(buttons) } : {}),
      ...(replyTo ? { replyTo } : {}),
    };
    return { fields, who, named, self, card, replyTo };
  }

  private async postPart(target: string, msg: MirrorMessage, text: string): Promise<string | null> {
    const { fields, who, named, self, replyTo } = this.prepare(target, msg, text);
    if (!self && this.o.direct) {
      const id = await this.postDirect(target, msg, text, msg.sender.kind === "room" ? undefined : named);
      if (id !== undefined) return id;
    }
    if (self) this.o.echoes?.begin();
    try {
      return await this.postViaBridge(fields, who, named, self);
    } catch (error) {
      // Cliq's webhook took the command but the handler's answer never came: it ran, so it must not be sent again.
      if (error instanceof BridgeError && error.answerLost) throw new PostAnswerLost();
      // A refused quote is sent again without it, never lost.
      if (replyTo && error instanceof BridgeError && /^Cliq refused the quoted post/.test(error.message)) {
        const fallback = { ...msg };
        delete fallback.replyToExternalId;
        return this.postPart(target, fallback, text);
      }
      // The handler answered that Cliq refused the post: the same post is refused again, so it is not retried.
      if (error instanceof BridgeError && BRIDGE_REFUSAL.test(error.message))
        throw new PermanentRefusal(error.message, error.message);
      throw error;
    } finally {
      if (self) this.o.echoes?.end();
    }
  }

  private async postViaBridge(
    fields: Record<string, string>,
    who: Record<string, string>,
    named: Record<string, string>,
    self: boolean,
  ): Promise<string | null> {
    let sent;
    try {
      sent = await this.o.bridge.run("send", { ...fields, ...who });
    } catch (error) {
      if (!self || (error instanceof BridgeError && error.answerLost)) throw error;
      // The connection could not post as the person (a scope it lacks): the bot posts it under their name instead.
      sent = await this.o.bridge.run("send", { ...fields, ...named });
    }
    const id = canonicalMessageId(sent.messageId);
    if (id) this.o.echoes?.own(id);
    return id;
  }

  /**
   * Several posts as one handler run (the lane's due posts, in order). One outcome per post that ran, in order: its id,
   * or the reason Cliq refused it for good. Fewer outcomes than posts means the run stopped at a refusal; the rest were
   * not tried and the core sends them next. A lost answer throws `PostAnswerLost` for the whole batch.
   */
  private async postBatch(target: string, msgs: MirrorMessage[]): Promise<BatchOutcome[]> {
    // The command is kept under the handler's size bound: the posts that do not fit are not sent and go in the next batch.
    const ops: Array<{ op: "send"; fields: Record<string, string> }> = [];
    let size = 0;
    for (const msg of msgs) {
      const { fields, who } = this.prepare(target, msg, this.wireText(msg));
      const op = { op: "send" as const, fields: { ...fields, ...who } };
      const length = JSON.stringify(op).length;
      if (ops.length > 0 && size + length > MAX_BATCH_BOX_CHARS) break;
      size += length;
      ops.push(op);
    }
    msgs = msgs.slice(0, ops.length);
    let items: BatchItem[];
    try {
      ({ items } = await this.o.bridge.batch(ops));
    } catch (error) {
      if (error instanceof BridgeError && error.answerLost) throw new PostAnswerLost();
      throw error;
    }
    const outcomes: BatchOutcome[] = [];
    for (const [index, item] of items.slice(0, msgs.length).entries()) {
      if (item.ok) {
        outcomes.push({ id: canonicalMessageId(item.messageId) });
        continue;
      }
      const error = item.error ?? "Cliq refused the post";
      const msg = msgs[index]!;
      if (/^Cliq refused the quoted post/.test(error) && msg.replyToExternalId) {
        // The quote is dropped, the post is not: it goes again on its own.
        const plain = { ...msg };
        delete plain.replyToExternalId;
        try {
          outcomes.push({ id: await this.postPart(target, plain, this.wireText(plain)) });
        } catch (retry) {
          if (retry instanceof PermanentRefusal) outcomes.push({ refused: retry.reason });
          else logger.warn("cliq batch: a post without its quote failed; it is tried again", {});
        }
        break;
      }
      outcomes.push({ refused: error });
      break;
    }
    return outcomes;
  }

  /**
   * One direct REST post. A message id: Cliq took it. `undefined`: it did not and the relay bridge should send it. A
   * post that may have landed (no answer, a 5xx, no id in the answer) is `PostAnswerLost`: recorded without an id and
   * found again by the delivery check, never posted a second time. Throws for a refusal the bridge would repeat (bot not
   * in the channel, no such channel). Never logs or throws the URL: the webhook token is a credential.
   */
  private async postDirect(
    target: string,
    msg: MirrorMessage,
    text: string,
    bot: { name: string; image?: string } | undefined,
  ): Promise<string | null | undefined> {
    const d = this.o.direct!;
    const { unique } = parseCliqTarget(target);
    const thread = msg.thread;
    const base = parseCliqWebhookUrl(d.webhookUrl);
    const inThreadChat = thread?.chatId ? thread.chatId : null;
    const path = inThreadChat
      ? `/api/v2/chats/${encodeURIComponent(inThreadChat)}/message`
      : `/api/v2/channelsbyname/${encodeURIComponent(unique)}/message`;
    const url = new URL(path, base.origin);
    url.searchParams.set("bot_unique_name", d.botName);
    url.searchParams.set("zapikey", base.searchParams.get("zapikey") ?? "");
    const buttons = this.buttons(msg);
    const body = {
      text,
      sync_message: true,
      ...(bot ? { bot } : {}),
      ...(buttons ? { buttons } : {}),
      ...(msg.replyToExternalId ? { reply_to: cliqWireId(msg.replyToExternalId) } : {}),
      ...(thread && !inThreadChat ? { thread_message_id: cliqWireId(thread.rootExternalId) } : {}),
    };
    let status: number;
    let answer: string;
    try {
      const response = await (d.fetch ?? fetch)(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(d.timeoutMs ?? 15_000),
      });
      status = response.status;
      answer = await response.text().catch(() => "");
    } catch {
      // Network failure or timeout: Cliq may or may not have it.
      throw new PostAnswerLost();
    }
    if (status >= 200 && status < 300) {
      const id = canonicalMessageId(messageIdOf(answer));
      if (id) return id;
      // Posted, but no id in the answer.
      throw new PostAnswerLost();
    }
    if (status >= 500) throw new PostAnswerLost();
    const code = codeOf(answer);
    // A refused quoted post is retried once without the quote.
    if (msg.replyToExternalId && status >= 400 && status < 500 && ![401, 403, 404, 408, 429].includes(status)) {
      const fallback = { ...msg };
      delete fallback.replyToExternalId;
      return this.postDirect(target, fallback, text, bot);
    }
    const said = `Cliq refused the post (${status}${code ? ` ${code}` : ""})`;
    // Refused for good: the channel is gone, the bot is not in it, or the request itself is wrong. No retry can fix it.
    if (PERMANENT_CODES.has(code)) throw new PermanentRefusal(said, said);
    // An auth or missing-scope answer: the relay bridge may still be allowed to post.
    if (status === 401 || status === 403 || status === 404) return undefined;
    // Cliq asked to slow down or timed out: a later try works.
    if (status === 408 || status === 429) throw new BridgeError(said);
    // Any other 4xx (an empty-body refusal included): the same post is refused every time.
    if (status >= 400 && status < 500) throw new PermanentRefusal(said, said);
    throw new BridgeError(said);
  }

  async readDelivery(target: string, thread: MirrorThreadRef | undefined, since: number) {
    const chat = thread?.chatId ?? parseCliqTarget(target).chatId;
    const { history } = await this.o.bridge.run(HISTORY_OP, {
      chat,
      fromtime: String(since),
      limit: String(HISTORY_LIMIT),
    });
    if (!history) return null;
    const messages = new Map<string, string>();
    let oldest = Infinity;
    let newest = -Infinity;
    for (const entry of history) {
      const id = canonicalMessageId(entry.id);
      if (!id) continue;
      messages.set(id, entry.text);
      const at = Number(entry.time);
      if (at > 0) {
        oldest = Math.min(oldest, at);
        newest = Math.max(newest, at);
      }
    }
    return {
      messages,
      covers: (at: number) => (history.length < HISTORY_LIMIT ? at >= since : at >= oldest && at <= newest),
      matches: (actual: string, expected: MirrorMessage) =>
        actual.trim() === this.wireText(expected).slice(0, HISTORY_TEXT_LIMIT).trim(),
    };
  }

  async edit(target: string, externalId: string, msg: MirrorMessage): Promise<boolean> {
    // A post inside a thread lives in the thread's own chat.
    const chatId = msg.thread?.chatId ?? parseCliqTarget(target).chatId;
    try {
      const buttons = this.buttons(msg);
      await this.o.bridge.run("edit", {
        chat: chatId,
        messageId: cliqWireId(externalId),
        text: clip(this.wireText(msg)),
        ...(buttons ? { buttons: JSON.stringify(buttons) } : {}),
      });
      return true;
    } catch (error) {
      // The platform refused: the core posts the new state as a new line. A transport failure still throws (retried).
      if (error instanceof BridgeError && /not[ _-]found|not[ _-]exists|does not exist/i.test(error.message))
        return false;
      if (error instanceof BridgeError && /^Cliq refused the edit:/.test(error.message))
        throw new PermanentRefusal(error.message);
      if (error instanceof BridgeError && /refused|invalid/i.test(error.message)) return false;
      throw error;
    }
  }

  /**
   * Deletes a sent post (the `delete` op: `DELETE /chats/<chat>/messages/<id>` through the connection, scope
   * `Messages.DELETE`). A post inside a thread lives in the thread's own chat. False when the platform refused; a
   * transport failure throws (retried).
   */
  async delete(target: string, externalId: string, thread?: MirrorThreadRef): Promise<boolean> {
    const chatId = thread?.chatId ?? parseCliqTarget(target).chatId;
    try {
      await this.o.bridge.run("delete", { chat: chatId, messageId: cliqWireId(externalId) });
      return true;
    } catch (error) {
      if (error instanceof BridgeError && /not[ _-]found|not[ _-]exists|does not exist/i.test(error.message))
        return true;
      if (error instanceof BridgeError && /refused|invalid/i.test(error.message)) return false;
      throw error;
    }
  }
}

/** Cliq's own codes for a post it refuses for good. */
const PERMANENT_CODES: ReadonlySet<string> = new Set(["bot_not_member", "channel_not_exists", "extra_param_found"]);

/** The handler's refusal sentences for a post (`refuse(...)` in the Deluge `send`): Cliq said no, a retry says it again. */
const BRIDGE_REFUSAL =
  /^Cliq refused the (thread post|post as you|post)\b|bot_not_member|channel_not_exists|extra_param_found/i;

function messageIdOf(answer: string): string {
  try {
    const v = JSON.parse(answer) as Record<string, unknown>;
    const id = v.message_id ?? (v.data as Record<string, unknown> | undefined)?.message_id;
    return typeof id === "string" || typeof id === "number" ? String(id) : "";
  } catch {
    return "";
  }
}

/** Cliq's short error code (`bot_not_member`, `channel_not_exists`), nothing else from the answer. */
function codeOf(answer: string): string {
  try {
    const v = JSON.parse(answer) as Record<string, unknown>;
    const c = v.code ?? v.error;
    return typeof c === "string" && /^[a-z_]{3,40}$/i.test(c) ? c : "";
  } catch {
    return "";
  }
}

/**
 * Cuts text into pieces of at most `max` characters at paragraph boundaries, else line boundaries, else (one endless
 * line) at the limit. Pieces are trimmed and none is empty.
 */
export function splitForCliq(text: string, max: number = MAX_TEXT): string[] {
  if (text.length <= max) return [text];
  const pieces: string[] = [];
  let current = "";
  const flush = (): void => {
    if (current.trim()) pieces.push(current.trim());
    current = "";
  };
  const add = (unit: string, glue: string): void => {
    if (current && current.length + glue.length + unit.length > max) flush();
    current = current ? current + glue + unit : unit;
  };
  for (const paragraph of text.split("\n\n")) {
    if (paragraph.length <= max) {
      add(paragraph, "\n\n");
      continue;
    }
    flush();
    for (const line of paragraph.split("\n")) {
      if (line.length <= max) {
        add(line, "\n");
        continue;
      }
      flush();
      for (let at = 0; at < line.length; at += max) pieces.push(line.slice(at, at + max));
    }
    flush();
  }
  flush();
  return pieces;
}

function clip(text: string): string {
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text;
}
