import type { MirrorAdapter, MirrorMessage } from "../mirror/mirror-types.js";
import { BridgeError, type CliqBridge, type RecentMessage } from "./cliq-bridge.js";
import { markdownToCliq } from "./client.js";
import { canonicalMessageId } from "./inbox.js";

/** Cliq's own cap is higher; staying under it leaves room for the markup conversion. */
const MAX_TEXT = 4000;
/** The handler clips each read-back message to this many characters. */
const READBACK_CLIP = 200;
const RESOLVE_TRIES = 3;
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

export interface CliqMirrorAdapterOptions {
  bridge: Pick<CliqBridge, "run">;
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
  readonly capabilities = { edit: true, customSender: true } as const;
  /** The newest read-back of the last post per target, so `resolveId` needs no second call when it already has it. */
  private readonly lastRecent = new Map<string, RecentMessage[]>();
  private readonly claimed = new Set<string>();

  constructor(private readonly o: CliqMirrorAdapterOptions) {}

  async post(target: string, msg: MirrorMessage): Promise<string | null> {
    const { unique, chatId } = parseCliqTarget(target);
    const text = clip(markdownToCliq(msg.text));
    // The core sends a `room` sender for a card (and for Squeak's own lines): the bot's own identity, no override.
    const card = msg.sender.kind === "room";
    const image = msg.sender.avatarUrl ?? this.o.defaultImage ?? "";
    const who = card ? {} : { name: msg.sender.name, ...(image ? { image } : {}) };
    const thread = msg.thread;
    // Through Cliq's REST post, which gives the message's id back and can start or join a thread.
    const sent = await this.o.bridge.run("send", {
      channel: unique,
      chat: chatId,
      text,
      ...who,
      ...(thread ? { thread: thread.rootExternalId } : {}),
      ...(thread?.chatId ? { threadChat: thread.chatId } : {}),
    });
    if (sent.rest) {
      if (sent.recent) this.lastRecent.set(chatId, sent.recent);
      const id = canonicalMessageId(sent.messageId);
      if (id) this.claimed.add(id);
      return id;
    }
    // A handler pasted before `send` existed answered a bare ok and posted nothing: send it the old way (no thread, no id).
    const result = await this.o.bridge.run(card ? "card" : "line", { channel: unique, chat: chatId, text, ...who });
    if (result.recent) this.lastRecent.set(chatId, result.recent);
    return null;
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

  async edit(target: string, externalId: string, msg: MirrorMessage): Promise<boolean> {
    // A post inside a thread lives in the thread's own chat.
    const chatId = msg.thread?.chatId ?? parseCliqTarget(target).chatId;
    try {
      await this.o.bridge.run("edit", { chat: chatId, messageId: externalId, text: clip(markdownToCliq(msg.text)) });
      return true;
    } catch (error) {
      // The platform refused: the core posts the new state as a new line. A transport failure still throws (retried).
      if (error instanceof BridgeError && /refused|not found|invalid/i.test(error.message)) return false;
      throw error;
    }
  }
}

function clip(text: string): string {
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text;
}
