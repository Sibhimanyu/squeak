import { randomBytes } from "node:crypto";

import { parseCliqWebhookUrl } from "./client.js";
import { signCliqBox, versionOf } from "./inbox.js";
import { logger } from "../utils/logger.js";

/**
 * The Mac's way to make Cliq do things it cannot do itself (no OAuth here): a signed JSON command POSTed to the bot's
 * Incoming Webhook handler, which runs the Cliq work in Deluge (`cliqMirrorHandlerBlocks` in setup.ts). The command is
 * `{box, sig}`: `box` is the JSON text, `sig` its HMAC with the relay secret, the same signing the other handlers use.
 */
export type BridgeOp =
  | "hello"
  | "ping"
  | "send"
  | "history"
  | "edit"
  | "delete"
  | "create-channel"
  | "repair"
  | "batch";

/**
 * One message of a channel's history (`history` op): `GET /chats/<chat>/messages?fromtime=&limit=`.
 * Empty strings mean Cliq did not say. `parentMessageId` and `chatType` are set on a thread's messages.
 */
export interface HistoryMessage {
  id: string;
  /** Epoch milliseconds, as Cliq wrote it. */
  time: string;
  senderId: string;
  senderName: string;
  /** `bot` or `user` when Cliq says. */
  senderType: string;
  text: string;
  chatType: string;
  parentMessageId: string;
  replyToId?: string;
  truncated?: boolean;
  /** Cliq reported buttons on the message (the probe reads this: a card whose buttons never arrived shows `false`). */
  hasButtons?: boolean;
}

/**
 * The `history` op's command fields (`bridge.run(HISTORY_OP, ...)`): `chat` is the channel's chat id (`CT_...`),
 * `fromtime` the epoch-millisecond start, `limit` optional (default 100, capped at 100 by the handler).
 */
export const HISTORY_OP = "history" satisfies BridgeOp;
export interface HistoryCommandFields {
  chat: string;
  fromtime: string;
  limit?: string;
}

/** Reads the handler's `history` list (the answer to `HISTORY_OP`); rows without an id are dropped. */
export function parseHistory(raw: unknown): HistoryMessage[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((r): r is Record<string, unknown> => typeof r === "object" && r !== null)
    .map((r) => ({
      id: asString(r.id),
      time: asString(r.time),
      senderId: asString(r.sender_id),
      senderName: asString(r.sender_name),
      senderType: asString(r.sender_type),
      text: asString(r.text),
      chatType: asString(r.chat_type),
      parentMessageId: asString(r.parent_message_id),
      ...(asString(r.reply_to_id) ? { replyToId: asString(r.reply_to_id) } : {}),
      ...(r.truncated === true ? { truncated: true } : {}),
      ...(r.has_buttons === true ? { hasButtons: true } : {}),
    }))
    .filter((m) => m.id !== "");
}

export interface HistoryThread {
  chatId: string;
  parentMessageId: string;
}

/** One op of a batch, as the handler answered it. */
export interface BatchItem {
  ok: boolean;
  error?: string;
  /** `send`: the id Cliq gave the message, as it wrote it. */
  messageId?: string;
  /** `send`: an as-you thread post was refused, so the bot posted it in the same thread instead. */
  fallback?: boolean;
}

/** One command of a batch: the op and its fields (all strings, the same as a single command's). */
export interface BatchOp {
  op: "send" | "edit" | "delete";
  fields: Record<string, string>;
}

/**
 * How much one handler run is given. Deluge caps a run's time and its outgoing calls, and the relay caps the result
 * record, so a batch stays small: eight ops (each one Cliq REST call) and a bounded command. Not measured against Cliq's
 * limits yet: `squeakd cliq probe` is what measures, and these numbers are written in docs/cliq.md once it has.
 */
export const MAX_BATCH_OPS = 8;
export const MAX_BATCH_BOX_CHARS = 24_000;

export interface BridgeResult {
  ok: boolean;
  error?: string;
  /** `history`: the messages since `fromtime`. */
  history?: HistoryMessage[];
  historyThreads?: HistoryThread[];
  historyNextToken?: string;
  /** `send`: an as-you thread post was refused, so the bot posted it in the same thread instead. */
  fallback?: boolean;
  /** The handler version the body carries (`v`, a derived hash: handler-contract.ts); absent from a paste that predates versions. */
  v?: string;
  /** `batch`: one answer per op run, in order. It is shorter than the batch when an op was refused: that one is last. */
  results?: BatchItem[];
  /** The command id the handler echoed into the body (`cmdid`); a body for another command is not an answer. */
  cmdId?: string;
  /** `repair`/`create-channel`: the channel's thread mode READ BACK from Cliq (v5), not assumed from the PUT. */
  threadsOn?: boolean;
  chatId?: string;
  uniqueName?: string;
  rest?: boolean;
  /** `send`: the id Cliq gave the message (`sync_message`), as it wrote it. */
  messageId?: string;
  /** `create-channel`: Cliq took the channel's thread setting (Squeak turned threads on itself). */
  threads?: boolean;
  /** `create-channel` and `repair`: the handler added the bot to the channel (`POST /bots/<bot>/associate`). */
  botAdded?: boolean;
  /** Which of Squeak's pasted pieces answered (`incoming` for the Incoming Webhook handler). */
  src?: string;
  /** `ping`: the one cheap call through the Cliq connection worked. */
  connection?: boolean;
}

/** A signed command, ready to send. `id` is also inside `box`; the relay fallback keys the result by it. */
export interface SignedCommand {
  id: string;
  box: string;
  sig: string;
}

/**
 * How a command's result gets back. The incoming-webhook handler's return never reaches the HTTP caller (docs/cliq.md),
 * so `RelayResultTransport` waits for the handler's signed result record on the relay.
 */
export interface BridgeTransport {
  /** `timing`, when given, is filled in: when the webhook accepted the command, and when the answer arrived (ms since the call began). */
  execute(command: SignedCommand, timing?: BridgeTiming): Promise<BridgeResult>;
}

export interface BridgeTiming {
  acceptedMs?: number;
  resultMs?: number;
}

export class BridgeError extends Error {
  /** The webhook took the command but the handler's result never came back: the command may well have run. */
  readonly answerLost: boolean;
  constructor(message: string, o: { answerLost?: boolean } = {}) {
    super(message);
    this.name = "BridgeError";
    this.answerLost = o.answerLost === true;
  }
}

const REQUEST_TIMEOUT_MS = 15_000;
/** How long a command waits for its relay record: the handler runs, posts to the relay, the inbox polls it. */
const RESULT_WAIT_MS = 45_000;

/** The bot's incoming-webhook URL from the one-way `/message` webhook URL (same bot, same `zapikey`). */
export function incomingUrlFrom(webhookUrl: string): URL {
  const url = parseCliqWebhookUrl(webhookUrl);
  const next = new URL(url);
  next.pathname = url.pathname.replace(/\/message\/?$/, "/incoming");
  if (!next.pathname.endsWith("/incoming")) throw new Error("SQUEAK_CLIQ_WEBHOOK_URL is not a bot /message URL");
  return next;
}

/** The bot's unique name, from the `/bots/<name>/message` URL. */
export function botNameFrom(webhookUrl: string): string {
  const match = /\/bots\/([^/]+)\//.exec(parseCliqWebhookUrl(webhookUrl).pathname);
  if (!match) throw new Error("SQUEAK_CLIQ_WEBHOOK_URL has no bot name");
  return match[1]!;
}

function asString(v: unknown): string {
  return typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
}

function parseBatchItems(raw: unknown[]): BatchItem[] {
  return raw
    .filter((r): r is Record<string, unknown> => typeof r === "object" && r !== null)
    .map((r) => {
      const error = asString(r.error);
      const messageId = asString(r.message_id);
      return {
        ok: r.ok === true || r.ok === "true",
        ...(error ? { error } : {}),
        ...(messageId ? { messageId } : {}),
        ...(r.fallback === true || r.fallback === "true" ? { fallback: true } : {}),
      };
    });
}

/** Reads a handler result: `{ok, ...}` at the top, or one level down under `output`, `data` or `response`. */
export function parseBridgeResult(raw: unknown): BridgeResult {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      throw new BridgeError("Cliq's handler answered something that is not JSON");
    }
  }
  if (typeof value !== "object" || value === null) throw new BridgeError("Cliq's handler gave no result");
  let obj = value as Record<string, unknown>;
  if (!("ok" in obj)) {
    for (const key of ["output", "data", "response"]) {
      const inner = obj[key];
      if (typeof inner === "object" && inner !== null && "ok" in inner) {
        obj = inner as Record<string, unknown>;
        break;
      }
    }
  }
  if (!("ok" in obj)) throw new BridgeError("Cliq's handler gave no result");
  const ok = obj.ok === true || obj.ok === "true";
  const results = Array.isArray(obj.results) ? parseBatchItems(obj.results) : undefined;
  const history = Array.isArray(obj.history) ? parseHistory(obj.history) : undefined;
  const historyThreads = Array.isArray(obj.history_threads)
    ? obj.history_threads
        .filter((r): r is Record<string, unknown> => typeof r === "object" && r !== null)
        .map((r) => ({ chatId: asString(r.chat_id), parentMessageId: asString(r.thread_message_id) }))
        .filter((r) => /^[\w-]+$/.test(r.chatId) && r.parentMessageId !== "")
    : undefined;
  const historyNextToken = asString(obj.history_next_token);
  const fallback = obj.fallback === true || obj.fallback === "true";
  const { v } = versionOf(obj.v);
  const cmdId = asString(obj.cmdid);
  const threadsOn = "threads_on" in obj ? obj.threads_on === true || obj.threads_on === "true" : undefined;
  const chatId = asString(obj.chat_id);
  const uniqueName = asString(obj.unique_name);
  const error = asString(obj.error);
  const rest = obj.rest === true || obj.rest === "true";
  const messageId = asString(obj.message_id);
  const threads = "threads" in obj ? obj.threads === true || obj.threads === "true" : undefined;
  const botAdded = "bot_added" in obj ? obj.bot_added === true || obj.bot_added === "true" : undefined;
  const src = asString(obj.src);
  const connection = "connection" in obj ? obj.connection === true || obj.connection === "true" : undefined;
  return {
    ok,
    ...(connection === undefined ? {} : { connection }),
    ...(threads === undefined ? {} : { threads }),
    ...(botAdded === undefined ? {} : { botAdded }),
    ...(src ? { src } : {}),
    ...(rest ? { rest } : {}),
    ...(messageId ? { messageId } : {}),
    ...(error ? { error } : {}),
    ...(results ? { results } : {}),
    ...(history ? { history } : {}),
    ...(historyThreads ? { historyThreads } : {}),
    ...(historyNextToken ? { historyNextToken } : {}),
    ...(fallback ? { fallback } : {}),
    ...(v ? { v } : {}),
    ...(cmdId ? { cmdId } : {}),
    ...(threadsOn === undefined ? {} : { threadsOn }),
    ...(chatId ? { chatId } : {}),
    ...(uniqueName ? { uniqueName } : {}),
  };
}

/** Results that arrive on the relay (`kind: "result"`), waited for by command id. The inbox hands them to `deliver`. */
export class ResultWaiter {
  private readonly waiting = new Map<string, (r: BridgeResult) => void>();
  private readonly early = new Map<string, BridgeResult>();

  deliver(id: string, result: BridgeResult): void {
    // An answer is matched by command id only: no id, or a body that names another command, answers nobody.
    if (!id || (result.cmdId !== undefined && result.cmdId !== id)) return;
    const resolve = this.waiting.get(id);
    if (resolve) {
      this.waiting.delete(id);
      resolve(result);
      return;
    }
    // Arrived before anyone waited (the POST returns after the handler ran): keep it briefly.
    this.early.set(id, result);
    if (this.early.size > 50) this.early.delete(this.early.keys().next().value as string);
  }

  wait(id: string, timeoutMs: number): Promise<BridgeResult> {
    const got = this.early.get(id);
    if (got) {
      this.early.delete(id);
      return Promise.resolve(got);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new BridgeError("Cliq did not answer in time", { answerLost: true }));
      }, timeoutMs);
      this.waiting.set(id, (r) => {
        clearTimeout(timer);
        resolve(r);
      });
    });
  }
}

/**
 * The transport. Cliq's incoming webhook never returns the handler's value to the caller (always 200
 * `{"user_ids":[..]}`, proven 2026-12-08), so the result comes back as a signed relay record, waited for by command id.
 * An HTTP body that does carry a result (`ok`) is used as is, so a Cliq that starts returning it keeps working.
 * `onWaiting` runs once the POST is accepted: the inbox is asked to poll now instead of at its next tick.
 */
export class RelayResultTransport implements BridgeTransport {
  constructor(
    private readonly url: URL,
    private readonly waiter: ResultWaiter,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = RESULT_WAIT_MS,
    private readonly onWaiting: () => void = () => undefined,
  ) {}

  async execute(command: SignedCommand, timing?: BridgeTiming): Promise<BridgeResult> {
    const began = Date.now();
    const response = await postCommand(this.fetchImpl, this.url, command);
    const text = await response.text().catch(() => "");
    if (timing) timing.acceptedMs = Date.now() - began;
    try {
      const direct = parseBridgeResult(text);
      if (timing) timing.resultMs = Date.now() - began;
      return direct;
    } catch {
      // Not a handler result (Cliq's own `{"user_ids":..}`): the relay record is the answer.
    }
    const answer = this.waiter.wait(command.id, this.timeoutMs).then((result) => {
      if (timing) timing.resultMs = Date.now() - began;
      return result;
    });
    try {
      this.onWaiting();
    } catch {
      // A wake-up that fails only means the next scheduled poll finds the record.
    }
    return answer;
  }
}

async function postCommand(fetchImpl: typeof fetch, url: URL, command: SignedCommand): Promise<Response> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ box: command.box, sig: command.sig }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    // Never put the URL in the message: its zapikey is the credential.
    throw new BridgeError(`Cliq unreachable: ${error instanceof Error ? error.name : "error"}`);
  }
  if (!response.ok) throw new BridgeError(`Cliq returned ${response.status}`);
  return response;
}

export interface CliqBridgeOptions {
  secret: string;
  transport: BridgeTransport;
  now?: () => number;
  newId?: () => string;
}

/** Signs commands and runs them through a transport. */
export class CliqBridge {
  private readonly now: () => number;
  private readonly newId: () => string;

  constructor(private readonly o: CliqBridgeOptions) {
    this.now = o.now ?? Date.now;
    this.newId = o.newId ?? (() => randomBytes(12).toString("hex"));
  }

  /** The signed form of a command: `at` lets the handler refuse an old copy. */
  sign(op: BridgeOp, fields: Record<string, string>): SignedCommand {
    const id = this.newId();
    const box = JSON.stringify({ op, id, at: this.now(), ...fields });
    return { id, box, sig: signCliqBox(this.o.secret, box) };
  }

  /** Runs a command and hands back the handler's answer as it came, refusals included (`run` throws on those). */
  execute(op: BridgeOp, fields: Record<string, string> = {}, timing?: BridgeTiming): Promise<BridgeResult> {
    return this.o.transport.execute(this.sign(op, fields), timing);
  }

  async run(op: BridgeOp, fields: Record<string, string> = {}, timing?: BridgeTiming): Promise<BridgeResult> {
    const result = await this.execute(op, fields, timing);
    if (!result.ok) throw new BridgeError(result.error ?? "Cliq refused the command");
    return result;
  }

  /**
   * Several posts, edits and deletes in one handler run: one webhook call and one wait for the answer, whatever the
   * count. Answers one item per op run, in order; it is shorter than `ops` when the handler stopped at a refused op (that
   * one is last, `ok: false`). One log line per batch: the op count and the round trip, no text, no ids.
   */
  async batch(ops: BatchOp[], timing: BridgeTiming = {}): Promise<{ items: BatchItem[]; v?: string }> {
    if (ops.length === 0 || ops.length > MAX_BATCH_OPS) throw new BridgeError("A batch holds one to eight ops");
    const began = Date.now();
    const encoded = JSON.stringify(ops.map((o) => ({ op: o.op, ...o.fields })));
    const result = await this.run("batch", { ops: encoded }, timing);
    const items = result.results;
    if (!items) throw new BridgeError("Cliq's handler answered the batch without results");
    logger.info("cliq batch", { ops: ops.length, ran: items.length, ms: Date.now() - began });
    return { items, ...(result.v ? { v: result.v } : {}) };
  }
}
