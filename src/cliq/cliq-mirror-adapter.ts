import {
  PermanentRefusal,
  PostAnswerLost,
  type MirrorAdapter,
  type MirrorMessage,
  type MirrorThreadRef,
} from "../mirror/mirror-types.js";
import { BridgeError, type CliqBridge, type RecentMessage } from "./cliq-bridge.js";
import { cliqButtonsPayload, markdownToCliq, parseCliqWebhookUrl } from "./client.js";
import { logger } from "../utils/logger.js";
import { canonicalMessageId, cliqWireId } from "./inbox.js";

/** Cliq's own cap is higher; staying under it leaves room for the markup conversion. */
const MAX_TEXT = 4000;
/** The handler clips each read-back message to this many characters. */
const READBACK_CLIP = 200;
const RESOLVE_TRIES = 3;
const CONTINUATION_TRIES = 3;
const CLAIMED_KEEP = 100;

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

/** A Cliq message id's two numbers, newest by the first (milliseconds). */
function idOrder(id: string): [number, number] {
  const [a, b] = id.split("_");
  return [Number(a) || 0, Number(b) || 0];
}

const squash = (s: string): string =>
  s
    .replace(/[*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();

/**
 * The id of the message Squeak just posted among the channel's recent ones: the newest whose clipped text equals what
 * was sent, and that no earlier post already took (two identical lines in a row are two messages).
 */
export function pickMessageId(recent: RecentMessage[], sentText: string, claimed: ReadonlySet<string>): string | null {
  const want = squash(markdownToCliq(sentText)).slice(0, READBACK_CLIP);
  let best: { id: string; order: [number, number] } | null = null;
  for (const m of recent) {
    if (claimed.has(m.id) || squash(m.text).slice(0, READBACK_CLIP) !== want) continue;
    const order = idOrder(m.id);
    if (!best || order[0] > best.order[0] || (order[0] === best.order[0] && order[1] > best.order[1])) {
      best = { id: m.id, order };
    }
  }
  return best?.id ?? null;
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
  private readonly byName = new Map<string, string>();
  private readonly storage: PeopleStorage | undefined;
  private readonly seed: PeopleBookOptions["seed"];
  constructor(options: PeopleBookOptions = {}) {
    this.storage = options.storage;
    this.seed = options.seed;
    for (const { name, id } of this.storage?.load() ?? []) {
      const key = name.trim().toLowerCase();
      if (key && id) this.byName.set(key, id);
    }
  }
  remember(name: string, cliqUserId: string): void {
    const key = name.trim().toLowerCase();
    if (!key || !cliqUserId) return;
    const changed = this.byName.get(key) !== cliqUserId;
    this.byName.set(key, cliqUserId);
    if (!changed) return;
    try {
      this.storage?.save(name.trim(), cliqUserId);
    } catch {
      // a book that cannot be written still works in memory
    }
  }
  private all(): Map<string, string> {
    const merged = new Map(this.byName);
    for (const { name, id } of this.seed?.() ?? []) {
      const key = name.trim().toLowerCase();
      if (key && id) merged.set(key, id);
    }
    return merged;
  }
  /** The name a user id was heard under (as typed), or null. */
  nameOf(cliqUserId: string): string | null {
    for (const [name, id] of this.all()) if (id === cliqUserId) return name;
    return null;
  }
  /** Names longest first, so "Ann Lee" is tried before "Ann". */
  names(): Array<{ name: string; id: string }> {
    return [...this.all()].map(([name, id]) => ({ name, id })).sort((a, b) => b.name.length - a.name.length);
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
  bridge: Pick<CliqBridge, "run">;
  /**
   * Posts straight to Cliq's REST API as the bot (the bot's webhook token authorizes it), which answers with the message
   * id at once: no relay record to wait for, so no lost answer and no duplicate. The relay bridge stays the fallback.
   * Absent: every post goes through the bridge.
   */
  direct?: {
    webhookUrl: string;
    botName: string;
    fetch?: typeof fetch;
    timeoutMs?: number;
    /** The Cliq function a card's buttons run (`squeakbutton`, with the owner's email). Absent: cards go without buttons. */
    buttonFunction?: { name: string; owner: string };
  };
  /** The picture a Duck or person line carries when it has none: one public https image. Absent: the bot's own. */
  defaultImage?: string;
  /** Waits between read-back tries; tests pass an instant one. */
  sleep?(ms: number): Promise<void>;
}

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * The Room mirror's Cliq side. Chat lines go out as the Duck's (or person's) own name and picture, once, never edited.
 * A milestone card goes out as the bot itself and is edited in place (an edit cannot keep a custom sender). The post goes through Cliq's REST API,
 * which returns the id; only a handler that predates that (or a refusal of the scope) falls back to reading the id back.
 */
export class CliqMirrorAdapter implements MirrorAdapter {
  readonly platform = "cliq";
  readonly capabilities = { edit: true, customSender: true, threads: true } as const;
  /** The newest read-back of the last post per target, so `resolveId` needs no second call when it already has it. */
  private readonly lastRecent = new Map<string, RecentMessage[]>();
  private readonly claimed = new Set<string>();

  constructor(private readonly o: CliqMirrorAdapterOptions) {}

  /**
   * A message over Cliq's limit goes out as consecutive posts (same sender, same thread), cut at paragraph and line
   * boundaries, never clipped. The first post's id is the message's id; the rest are continuations the mirror does not track.
   */
  async post(target: string, msg: MirrorMessage): Promise<string | null> {
    const mentioned = this.o.people ? applyMentions(markdownToCliq(msg.text), this.o.people) : markdownToCliq(msg.text);
    const parts = splitForCliq(mentioned);
    if (parts.length <= 1) return this.postPart(target, msg, parts[0] ?? "");
    const first = await this.postPart(target, { ...msg, text: parts[0]! }, parts[0]!);
    for (const part of parts.slice(1)) {
      // Buttons stay on the first part only.
      const next: MirrorMessage = { ...msg, text: part };
      delete next.buttons;
      await this.postContinuation(target, next, part);
    }
    return first;
  }

  /** A continuation is retried a few times; the first part is already out, so a failure here must not repost it. */
  private async postContinuation(target: string, msg: MirrorMessage, text: string): Promise<void> {
    for (let attempt = 1; attempt <= CONTINUATION_TRIES; attempt++) {
      try {
        await this.postPart(target, msg, text);
        return;
      } catch (error) {
        if (error instanceof PostAnswerLost) return;
        if (attempt === CONTINUATION_TRIES) {
          logger.warn("cliq mirror: a continuation of a long post did not go out", {
            error: error instanceof Error ? error.message : String(error),
          });
        } else {
          await (this.o.sleep ?? wait)(500);
        }
      }
    }
  }

  private async postPart(target: string, msg: MirrorMessage, text: string): Promise<string | null> {
    const { unique, chatId } = parseCliqTarget(target);
    // The core sends a `room` sender for a card (and for Squeak's own lines): the bot's own identity, no override.
    const card = msg.sender.kind === "room";
    const image = msg.sender.avatarUrl ?? this.o.defaultImage ?? "";
    const named = { name: msg.sender.name, ...(image ? { image } : {}) };
    // The Owner speaks as themselves: the connection posts with no bot at all (their real Cliq identity).
    const self = !card && msg.sender.self === true;
    // As the Owner the Deluge sends no bot sender; the name and image only reach its thread fallback (a bot post
    // under the Owner's name).
    const who = card ? {} : self ? { asUser: "1", ...named } : named;
    const thread = msg.thread;
    // Through Cliq's REST post, which gives the message's id back and can start or join a thread.
    const fields = {
      channel: unique,
      chat: chatId,
      text,
      ...(thread ? { thread: cliqWireId(thread.rootExternalId) } : {}),
      ...(thread?.chatId ? { threadChat: thread.chatId } : {}),
    };
    if (!self && this.o.direct) {
      const id = await this.postDirect(target, msg, text, card ? undefined : named);
      if (id !== undefined) return id;
    }
    if (self) this.o.echoes?.begin();
    try {
      return await this.postViaBridge({ unique, chatId, text, fields, who, named, self, card });
    } catch (error) {
      // Cliq's webhook took the command but the handler's answer never came: it ran, so it must not be sent again.
      if (error instanceof BridgeError && error.answerLost) throw new PostAnswerLost();
      // The handler answered that Cliq refused the post: the same post is refused again, so it is not retried.
      if (error instanceof BridgeError && BRIDGE_REFUSAL.test(error.message))
        throw new PermanentRefusal(error.message, error.message);
      throw error;
    } finally {
      if (self) this.o.echoes?.end();
    }
  }

  private async postViaBridge(p: {
    unique: string;
    chatId: string;
    text: string;
    fields: Record<string, string>;
    who: Record<string, string>;
    named: Record<string, string>;
    self: boolean;
    card: boolean;
  }): Promise<string | null> {
    const { unique, chatId, text, fields, who, named, self, card } = p;
    let sent;
    try {
      sent = await this.o.bridge.run("send", { ...fields, ...who });
    } catch (error) {
      if (!self || (error instanceof BridgeError && error.answerLost)) throw error;
      // The connection could not post as the person (a scope it lacks): the bot posts it under their name instead.
      sent = await this.o.bridge.run("send", { ...fields, ...named });
    }
    if (sent.rest) {
      if (sent.recent) this.lastRecent.set(chatId, sent.recent);
      const id = canonicalMessageId(sent.messageId);
      if (id) {
        this.claimed.add(id);
        this.o.echoes?.own(id);
      }
      return id;
    }
    // A handler pasted before `send` existed answered a bare ok and posted nothing: send it the old way (no thread, no id).
    const result = await this.o.bridge.run(card ? "card" : "line", {
      channel: unique,
      chat: chatId,
      text,
      ...(card ? {} : named),
    });
    if (result.recent) this.lastRecent.set(chatId, result.recent);
    return null;
  }

  /**
   * One direct REST post. A message id: Cliq took it. `undefined`: it did not (or cannot be told) and the relay bridge
   * should send it; a post that may have landed is looked for first, so the fallback never doubles it. Throws for a
   * refusal the bridge would repeat (bot not in the channel, no such channel). Never logs or throws the URL: the
   * webhook token is a credential.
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
    const fn = d.buttonFunction;
    const buttons =
      fn && msg.buttons && msg.buttons.length > 0
        ? cliqButtonsPayload(msg.buttons.map((b) => ({ label: b.label, key: b.key, function: fn })))
        : null;
    const body = {
      text,
      sync_message: true,
      ...(bot ? { bot } : {}),
      ...(buttons ? { buttons } : {}),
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
      return this.foundOrFallback(target, msg);
    }
    if (status >= 200 && status < 300) {
      const id = canonicalMessageId(messageIdOf(answer));
      if (id) {
        this.claimed.add(id);
        return id;
      }
      // Posted but no id in the answer: read it back rather than post again.
      return this.foundOrFallback(target, msg);
    }
    if (status >= 500) return this.foundOrFallback(target, msg);
    const code = codeOf(answer);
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

  private async foundOrFallback(target: string, msg: MirrorMessage): Promise<string | null | undefined> {
    const found = await this.findPosted(target, msg).catch(() => null);
    return found ?? undefined;
  }

  async resolveId(target: string, sent: MirrorMessage): Promise<string | null> {
    const { chatId } = parseCliqTarget(target);
    const sleep = this.o.sleep ?? wait;
    for (let attempt = 1; attempt <= RESOLVE_TRIES; attempt++) {
      let recent = this.lastRecent.get(chatId);
      this.lastRecent.delete(chatId);
      if (!recent) {
        try {
          recent = (await this.o.bridge.run("recent", { chat: chatId })).recent ?? [];
        } catch (error) {
          if (!(error instanceof BridgeError)) throw error;
          recent = [];
        }
      }
      const id = pickMessageId(recent, sent.text, this.claimed);
      if (id) {
        this.claimed.add(id);
        if (this.claimed.size > CLAIMED_KEEP) this.claimed.delete(this.claimed.values().next().value as string);
        return id;
      }
      if (attempt < RESOLVE_TRIES) await sleep(700);
    }
    return null;
  }

  /**
   * A post's call failed (a timeout: Cliq's answer comes back through a relay record that may never arrive) but Cliq may
   * have posted: the channel's last messages are read, and a message with this text from this sender is the post. Its id
   * is claimed so it is not taken twice. Null when it is not there (the failure was real); throws when the read itself fails (nothing is known then).
   */
  async findPosted(target: string, sent: MirrorMessage): Promise<string | null> {
    const { chatId } = parseCliqTarget(target);
    const recent: RecentMessage[] =
      (await this.o.bridge.run("recent", { chat: sent.thread?.chatId ?? chatId })).recent ?? [];
    const name = sent.sender.name.toLowerCase();
    const fromSender = recent.filter((m) => m.sender.toLowerCase() === name);
    const id = pickMessageId(fromSender.length ? fromSender : recent, sent.text, this.claimed);
    if (!id) return null;
    this.claimed.add(id);
    return id;
  }

  async edit(target: string, externalId: string, msg: MirrorMessage): Promise<boolean> {
    // A post inside a thread lives in the thread's own chat.
    const chatId = msg.thread?.chatId ?? parseCliqTarget(target).chatId;
    try {
      await this.o.bridge.run("edit", {
        chat: chatId,
        messageId: cliqWireId(externalId),
        text: clip(markdownToCliq(msg.text)),
      });
      return true;
    } catch (error) {
      // The platform refused: the core posts the new state as a new line. A transport failure still throws (retried).
      if (error instanceof BridgeError && /refused|not found|invalid/i.test(error.message)) return false;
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
      if (error instanceof BridgeError && /refused|not found|invalid/i.test(error.message)) return false;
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
