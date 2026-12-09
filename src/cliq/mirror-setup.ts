import fs from "node:fs";
import path from "node:path";

import Database from "better-sqlite3";

import { MirrorStore } from "../mirror/mirror-store.js";
import { readEnvValues } from "../squeak/channels-setup.js";
import { logger } from "../utils/logger.js";
import {
  BridgeError,
  CliqBridge,
  RelayResultTransport,
  ResultWaiter,
  botNameFrom,
  incomingUrlFrom,
  parseBridgeResult,
  type BridgeTransport,
} from "./cliq-bridge.js";
import { bindCliqMirror, CLIQ_PLATFORM } from "./cliq-mirror.js";
import { parseCliqTarget } from "./cliq-mirror-adapter.js";
import { parseCliqWebhookUrl } from "./client.js";
import type { CliqHandlers } from "./handlers.js";
import { expectedVersions } from "./handler-contract.js";
import { CLIQ_MIRROR_CONNECTION, CLIQ_MIRROR_SCOPES, cliqMirrorHandlerBlocks } from "./setup.js";

/** What the Cliq side tells the setup as it happens (the inbox hooks call these). */
export interface MirrorSetupEvents {
  /** A signed `room` record arrived from a channel: the bot is in it and hears it. */
  heard(chatId: string): void;
  /** A signed `joined` record: the bot was added to a channel. */
  joined(chatId: string): void;
  /** A bridge command's result that came back on the relay (the fallback transport). */
  deliverResult(cmdId: string, body: string): void;
}

export interface MirrorCopy {
  label: string;
  /** Where to paste it, in Cliq's words. */
  where?: string;
  value: string;
}

export interface MirrorStep {
  id: "webhook" | "participation" | "connection" | "handlers" | "pond";
  title: string;
  detail: string;
  done: boolean;
  /** Exact things to copy for this step; the screen gives each a Copy button. */
  copies: MirrorCopy[];
}

export interface MirrorBindingView {
  pondId: string;
  pondName: string;
  channelName: string;
  chatId: string;
  /** ISO time the Pond was linked. */
  since: string;
  /** The bot has been seen in the channel (it joined, or it heard a message there). */
  botInChannel: boolean;
  /** Squeak turned threads on when it made the channel (null: not known, a channel made before this was recorded). */
  threads: boolean | null;
}

export interface MirrorPondOption {
  pondId: string;
  pondName: string;
}

export interface MirrorLastCheck {
  at: string;
  ok: boolean;
  /** Plain words for the screen. */
  message: string;
  error?: string;
  connection?: boolean;
}

export interface MirrorView {
  steps: MirrorStep[];
  connection: { name: string; scopes: string[] };
  bindings: MirrorBindingView[];
  ponds: MirrorPondOption[];
  lastCheck?: MirrorLastCheck;
  /** The session host's mirror is running; false after the host started without Cliq's settings. */
  mirrorRunning: boolean;
  /** Said when something outside the screen's steps needs doing (a restart). */
  note?: string;
}

export type MirrorOutcome =
  | { ok: true; message: string; channelName?: string; chatId?: string }
  | { ok: false; reason: string };

interface StateFile {
  participationAt?: string;
  /** Chats the bot was seen in, by chat id, with the ISO time. */
  seen?: Record<string, string>;
  lastCheck?: MirrorLastCheck;
  /** Channels Squeak made, by chat id: did Cliq take the thread setting. */
  threads?: Record<string, boolean>;
}

/** The little state beside `cliq-state.json`: chats the bot was seen in, and whether threads took per channel. */
export const CLIQ_MIRROR_STATE_FILE = "cliq-mirror-state.json";
const STATE_FILE = CLIQ_MIRROR_STATE_FILE;
const MAX_SEEN = 200;
const BOT_SETTINGS =
  "Allow users to add this bot to any channel, Send messages, Listen to messages, Auto-follow threads";
const BOT_WHERE = "Cliq › Bots › Squeak › Edit Bot";

export interface CliqMirrorSetupOptions {
  envPath: string;
  supportDir: string;
  handlers: Pick<CliqHandlers, "relaySettings" | "ensure">;
  /** Asks the session host whether its mirror is running. */
  hostMirrorRunning: () => Promise<boolean>;
  now?: () => number;
  fetch?: typeof fetch;
  /** Tests give a transport; the real one is built from the saved settings. */
  transport?: BridgeTransport;
  /** Asks the inbox to poll now: a command is waiting for its relay result. */
  pollNow?: () => void;
  /** Asks the session host to look at Cliq's settings and bindings again (no restart). */
  reloadHost?: () => void;
}

/**
 * Room in Cliq, guided (Settings > Extensions > Zoho Cliq): everything the Mac screen draws, computed here. Holds the
 * little state the Cliq side cannot be asked for (was the bot ever heard, what the last Check said) in a file beside
 * `cliq-state.json`. The handler code holds the signing secret: it only travels on the token-gated control route and is
 * never logged.
 */
export class CliqMirrorSetup implements MirrorSetupEvents {
  /** Results of this daemon's own commands that come back on the relay (the fallback transport). */
  private readonly waiter = new ResultWaiter();
  private readonly binding = new Set<string>();

  constructor(private readonly o: CliqMirrorSetupOptions) {}

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  // ---- state file ---------------------------------------------------------------------------------------------------

  private readState(): StateFile {
    try {
      const value = JSON.parse(fs.readFileSync(path.join(this.o.supportDir, STATE_FILE), "utf8")) as StateFile;
      return typeof value === "object" && value !== null ? value : {};
    } catch {
      return {};
    }
  }

  private writeState(state: StateFile): void {
    try {
      fs.writeFileSync(path.join(this.o.supportDir, STATE_FILE), JSON.stringify(state), { mode: 0o600 });
    } catch {
      // A missing note must never stop an answer.
    }
  }

  private see(chatId: string): void {
    const state = this.readState();
    const at = new Date(this.now()).toISOString();
    const seen = { ...state.seen };
    if (chatId) seen[chatId] = at;
    const keys = Object.keys(seen);
    if (keys.length > MAX_SEEN) {
      for (const key of keys.sort((x, y) => (seen[x]! < seen[y]! ? -1 : 1)).slice(0, keys.length - MAX_SEEN)) {
        delete seen[key];
      }
    }
    this.writeState({ ...state, participationAt: state.participationAt ?? at, seen });
  }

  heard(chatId: string): void {
    this.see(chatId);
  }

  joined(chatId: string): void {
    this.see(chatId);
  }

  deliverResult(cmdId: string, body: string): void {
    if (!cmdId) return;
    try {
      this.waiter.deliver(cmdId, parseBridgeResult(body));
    } catch {
      // not a result this Mac understands
    }
  }

  // ---- reading ------------------------------------------------------------------------------------------------------

  private env(): Record<string, string> {
    return readEnvValues(this.o.envPath);
  }

  private nativeDbPath(): string {
    return path.join(this.o.supportDir, "native.db");
  }

  private openDb(readonly = false): InstanceType<typeof Database> | null {
    const file = this.nativeDbPath();
    if (!fs.existsSync(file)) return null;
    const db = new Database(file, readonly ? { readonly: true } : {});
    db.pragma("busy_timeout = 3000");
    return db;
  }

  private ponds(db: InstanceType<typeof Database> | null): Array<{ id: string; name: string }> {
    if (!db) return [];
    try {
      // Newest activity first: the latest chat in any of the Pond's workspaces, else when the Pond was made.
      return db
        .prepare(
          `SELECT p.id AS id, p.name AS name,
             COALESCE((SELECT MAX(s.updated_at) FROM sessions s JOIN workspaces w ON w.id = s.workspace_id
                       WHERE w.project_id = p.id), p.created_at) AS active
           FROM projects p ORDER BY active DESC, p.id`,
        )
        .all() as Array<{ id: string; name: string }>;
    } catch {
      return [];
    }
  }

  private sqliteIso(value: string | undefined): string {
    if (!value) return new Date(this.now()).toISOString();
    const t = Date.parse(`${value.replace(" ", "T")}Z`);
    return Number.isFinite(t) ? new Date(t).toISOString() : new Date(this.now()).toISOString();
  }

  private connectionName(env: Record<string, string>): string {
    const name = env.SQUEAK_CLIQ_MIRROR_CONNECTION?.trim();
    return name && /^[A-Za-z0-9._-]+$/.test(name) ? name : CLIQ_MIRROR_CONNECTION;
  }

  async view(): Promise<MirrorView> {
    await this.o.handlers.ensure().catch(() => undefined);
    const env = this.env();
    const state = this.readState();
    const webhook = env.SQUEAK_CLIQ_WEBHOOK_URL?.trim() ?? "";
    const ownerId = env.SQUEAK_CLIQ_OWNER_ID?.trim() ?? "";
    const connection = this.connectionName(env);
    const db = this.openDb();
    let bindings: MirrorBindingView[] = [];
    let ponds: MirrorPondOption[] = [];
    try {
      const all = this.ponds(db);
      const names = new Map(all.map((p) => [p.id, p.name]));
      if (db) {
        const store = new MirrorStore(db as never);
        const times = store.boundAt(CLIQ_PLATFORM);
        for (const b of store.listBindings(CLIQ_PLATFORM)) {
          let target: { unique: string; chatId: string };
          try {
            target = parseCliqTarget(b.target);
          } catch {
            continue;
          }
          bindings.push({
            pondId: b.pondId,
            pondName: names.get(b.pondId) ?? b.pondId,
            channelName: target.unique,
            chatId: target.chatId,
            since: this.sqliteIso(times.get(b.pondId)),
            botInChannel: Boolean(state.seen?.[target.chatId]),
            threads: state.threads?.[target.chatId] ?? null,
          });
        }
        bindings = bindings.sort((a, b) => (a.since < b.since ? 1 : a.since > b.since ? -1 : 0));
        const bound = new Set(bindings.map((b) => b.pondId));
        ponds = all.filter((p) => !bound.has(p.id)).map((p) => ({ pondId: p.id, pondName: p.name }));
      }
    } finally {
      db?.close();
    }

    const settings = this.o.handlers.relaySettings();
    let botName = "";
    let cliqHost = "";
    try {
      if (webhook) {
        botName = botNameFrom(webhook);
        cliqHost = parseCliqWebhookUrl(webhook).hostname;
      }
    } catch {
      // A bad URL: the first step stays open.
    }
    const check = state.lastCheck;
    const webhookDone = Boolean(botName && ownerId);
    const handlerCopies: MirrorCopy[] = [];
    if (settings && botName && cliqHost) {
      try {
        const code = cliqMirrorHandlerBlocks(settings, { bot: botName, connection, cliqHost });
        handlerCopies.push(
          {
            label: "Handler 1",
            where: "Bots › Squeak › Edit Handlers › Incoming Webhook Handler",
            value: code.incoming,
          },
          {
            label: "Handler 2",
            where: "Bots › Squeak › Edit Handlers › Participation Handler",
            value: code.participation,
          },
        );
      } catch {
        // A name the generator refuses: no code, the step says what is missing.
      }
    }
    const steps: MirrorStep[] = [
      {
        id: "webhook",
        title: "Squeak's bot",
        detail: webhookDone
          ? "The bot's webhook and your Zoho user id are saved."
          : "Set up Cliq cards and replies above first: Room in Cliq uses the same bot, webhook and user id.",
        done: webhookDone,
        copies: [],
      },
      {
        id: "participation",
        title: "Let the bot join channels",
        detail: state.participationAt
          ? "The bot has been heard in a channel."
          : `In ${BOT_WHERE}, tick the four settings, then save. Cliq cannot tell Squeak this was done; this ticks when the bot first hears a channel.`,
        done: Boolean(state.participationAt),
        copies: [{ label: "Bot settings to tick", where: BOT_WHERE, value: BOT_SETTINGS }],
      },
      {
        id: "connection",
        title: "Make the Cliq connection",
        detail: check?.connection
          ? `The ${connection} connection works.`
          : `In Cliq open Integrations › Connections › Create, choose Default Services › Zoho Cliq, name it ${connection}, add the scopes below and connect it with your own account. Then press Check.`,
        done: check?.connection === true,
        copies: [
          { label: "Connection name", where: "Integrations › Connections", value: connection },
          { label: "Scopes", where: "Integrations › Connections", value: CLIQ_MIRROR_SCOPES.join(",") },
        ],
      },
      {
        id: "handlers",
        title: "Paste the two handlers",
        detail:
          check?.ok === true
            ? "The Incoming Webhook Handler answered. The Participation Handler ticks above when the bot first hears a channel."
            : handlerCopies.length > 0
              ? "Paste each into its place, replacing everything there, and save. Then press Check."
              : "The handlers need the cards setup above to be finished first.",
        done: check?.ok === true,
        copies: handlerCopies,
      },
      {
        id: "pond",
        title: "Link a Pond",
        detail:
          bindings.length > 0
            ? `${bindings.length === 1 ? "One Pond is" : `${bindings.length} Ponds are`} linked.`
            : "Pick a Pond below. Squeak makes a private channel for it in Cliq.",
        done: bindings.length > 0,
        copies: [],
      },
    ];
    const mirrorRunning = await this.o.hostMirrorRunning().catch(() => false);
    return {
      steps,
      connection: { name: connection, scopes: [...CLIQ_MIRROR_SCOPES] },
      bindings,
      ponds,
      ...(check ? { lastCheck: check } : {}),
      mirrorRunning,
      ...(webhookDone && !mirrorRunning
        ? { note: "Squeak's session host started before Cliq was set up. Restart Squeak so it can mirror the Room." }
        : {}),
    };
  }

  // ---- commands -----------------------------------------------------------------------------------------------------

  /** The bridge for the saved settings, or null while the cards setup is unfinished. Throws on a bad webhook URL. */
  private bridge(needOwner = true): { bridge: CliqBridge; transport: BridgeTransport } | null {
    const env = this.env();
    const webhook = env.SQUEAK_CLIQ_WEBHOOK_URL?.trim();
    const secret = env.SQUEAK_CLIQ_RELAY_SECRET?.trim();
    if (!webhook || !secret || (needOwner && !env.SQUEAK_CLIQ_OWNER_ID?.trim())) return null;
    const url = incomingUrlFrom(webhook);
    const transport =
      this.o.transport ?? new RelayResultTransport(url, this.waiter, this.o.fetch, undefined, () => this.o.pollNow?.());
    return { bridge: new CliqBridge({ secret, transport, now: this.o.now ?? Date.now }), transport };
  }

  /** What the old setup recorded, so an install made before the wizard still counts its pieces as heard. */
  legacyEvidence(): { participationAt?: string; checkOk: boolean } {
    const state = this.readState();
    return {
      ...(state.participationAt ? { participationAt: state.participationAt } : {}),
      checkOk: state.lastCheck?.ok === true,
    };
  }

  /**
   * A signed `hello` to the Incoming Webhook handler. True when it answered over the HTTP return. (The handler also
   * posts a signed `result` record with `src: incoming`, which the inbox hears even when the return does not arrive.)
   */
  async hello(): Promise<boolean> {
    try {
      const made = this.bridge(false);
      if (!made) return false;
      const result = await made.transport.execute(made.bridge.sign("hello", {}));
      return result.ok;
    } catch {
      return false;
    }
  }

  /**
   * A bare signed `ping`, for the setup wizard's connection step: it needs no owner yet (setup confirms the owner after
   * the handlers) and writes no state. `connection` is the handler's own word on the squeakmirror connection.
   */
  async ping(): Promise<{ ok: boolean; connection?: boolean; error?: string }> {
    try {
      const made = this.bridge(false);
      if (!made) return { ok: false, error: "not set up" };
      const result = await made.transport.execute(made.bridge.sign("ping", {}));
      return {
        ok: result.ok,
        ...(result.connection !== undefined ? { connection: result.connection } : {}),
        ...(result.error ? { error: result.error } : {}),
      };
    } catch {
      return { ok: false, error: "unreachable" };
    }
  }

  /**
   * Sends a `ping` through the bot's Incoming Webhook handler. The handler answering proves the handler is pasted with
   * this Mac's secret; its `connection` field proves one call through the Cliq connection worked.
   */
  async check(): Promise<MirrorLastCheck> {
    const at = new Date(this.now()).toISOString();
    const finish = (r: Omit<MirrorLastCheck, "at">): MirrorLastCheck => {
      const last = { at, ...r };
      this.writeState({ ...this.readState(), lastCheck: last });
      return last;
    };
    let made: ReturnType<CliqMirrorSetup["bridge"]>;
    try {
      made = this.bridge();
    } catch {
      return finish({ ok: false, message: "The bot's webhook URL is not one Squeak can use.", error: "bad webhook" });
    }
    if (!made) {
      return finish({
        ok: false,
        message: "Finish the cards setup above first: the webhook, your Zoho user id and the handlers.",
        error: "not set up",
      });
    }
    try {
      // `run` would throw on ok:false; a check wants the handler's own answer.
      const result = await made.transport.execute(made.bridge.sign("ping", {}));
      if (!result.ok) {
        return finish({
          ok: false,
          message: `Cliq's handler refused the check: ${result.error ?? "no reason given"}.`,
          error: result.error ?? "refused",
        });
      }
      if (result.connection === false) {
        return finish({
          ok: true,
          connection: false,
          message: `The handler answered, but the ${this.connectionName(this.env())} connection did not work. Check its name, that it is connected, and its six scopes.`,
        });
      }
      return finish({
        ok: true,
        ...(result.connection === true ? { connection: true } : {}),
        message:
          result.connection === true
            ? "The handler answered and the connection works."
            : "The handler answered, but not about the connection. Paste Handler 1 again, then press Check.",
      });
    } catch (error) {
      logger.warn("cliq mirror check failed");
      const reason = error instanceof BridgeError ? error.message : "Cliq could not be reached";
      return finish({
        ok: false,
        message: `${reason}. Check that Handler 1 is pasted in the Incoming Webhook Handler and saved.`,
        error: reason,
      });
    }
  }

  async bind(pondId: string): Promise<MirrorOutcome> {
    if (!pondId) return { ok: false, reason: "Say which Pond." };
    if (this.binding.has(pondId)) return { ok: false, reason: "That Pond is being linked already." };
    const made = (() => {
      try {
        return this.bridge();
      } catch {
        return null;
      }
    })();
    if (!made)
      return { ok: false, reason: "Finish the cards setup first: the webhook, your Zoho user id and the handlers." };
    this.binding.add(pondId);
    const db = this.openDb();
    try {
      if (!db) return { ok: false, reason: "Squeak has no Ponds yet." };
      const pond = this.ponds(db).find((p) => p.id === pondId);
      if (!pond) return { ok: false, reason: "That Pond is not on this Mac." };
      const store = new MirrorStore(db as never);
      if (store.getBinding(pondId, CLIQ_PLATFORM)) return { ok: false, reason: "That Pond is linked already." };
      const made2 = await bindCliqMirror(pondId, pond.name, { bridge: made.bridge, store });
      this.learn(made2.chatId, made2);
      this.nudgeHost();
      return {
        ok: true,
        channelName: made2.unique,
        chatId: made2.chatId,
        message:
          made2.botAdded === true
            ? `Channel ${made2.unique} created and the Squeak bot is in it.`
            : `Channel ${made2.unique} created. Add the Squeak bot to it: in Cliq open the Squeak bot's profile and choose Add to channel.`,
      };
    } catch (error) {
      logger.warn("cliq mirror bind failed");
      return {
        ok: false,
        reason:
          error instanceof BridgeError
            ? `${error.message}. Press Check to see which step is missing.`
            : "Could not make the channel.",
      };
    } finally {
      this.binding.delete(pondId);
      db?.close();
    }
  }

  /** What a create or a repair learned about a channel: the bot is in it (heard, for the view), and whether threads took. */
  private learn(chatId: string, found: { threads: boolean | null; botAdded: boolean | null }): void {
    if (found.botAdded === true) this.see(chatId);
    if (found.threads !== null) {
      const state = this.readState();
      this.writeState({ ...state, threads: { ...state.threads, [chatId]: found.threads } });
    }
  }

  /** Tells the session host that Cliq's settings or a binding changed, so its mirror starts or follows without a restart. */
  private nudgeHost(): void {
    try {
      this.o.reloadHost?.();
    } catch {
      // The host also looks again at its next inbound or status ask.
    }
  }

  /**
   * Repairs an already linked channel: adds the bot (`POST /bots/<bot>/associate`) and turns threads on
   * (`PUT /channels/<id>` with `config.reply_mode`), both through the signed `repair` command.
   */
  async repair(pondId: string): Promise<MirrorOutcome> {
    if (!pondId) return { ok: false, reason: "Say which Pond." };
    const made = (() => {
      try {
        return this.bridge();
      } catch {
        return null;
      }
    })();
    if (!made)
      return { ok: false, reason: "Finish the cards setup first: the webhook, your Zoho user id and the handlers." };
    const db = this.openDb();
    if (!db) return { ok: false, reason: "That Pond is not linked." };
    try {
      const existing = new MirrorStore(db as never).getBinding(pondId, CLIQ_PLATFORM);
      if (!existing) return { ok: false, reason: "That Pond is not linked." };
      let target: { unique: string; chatId: string };
      try {
        target = parseCliqTarget(existing.target);
      } catch {
        return { ok: false, reason: "That channel was linked by hand; Squeak cannot repair it." };
      }
      const result = await made.bridge.execute("repair", { channel: target.unique, chat: target.chatId });
      // Key names only, never values: the answer can carry ids.
      logger.info("cliq mirror repair answer", { keys: Object.keys(result).sort(), v: result.v ?? null });
      // In order: refused, then the handler's version, then the fields.
      if (!result.ok) return { ok: false, reason: `Cliq refused: ${result.error ?? "no reason given"}` };
      if (result.v !== expectedVersions().incoming)
        return {
          ok: false,
          reason: "Cliq's handler is out of date; paste the Incoming Webhook handler again in Settings, then press Fix.",
        };
      if (result.botAdded === undefined) return { ok: false, reason: "Cliq's answer was missing bot_added." };
      if (result.threadsOn === undefined) return { ok: false, reason: "Cliq's answer was missing threads_on." };
      this.learn(target.chatId, { threads: result.threadsOn, botAdded: result.botAdded });
      if (result.botAdded && result.threadsOn) return { ok: true, message: "Fixed." };
      return {
        ok: false,
        reason: !result.botAdded
          ? "Cliq would not add the bot. In Cliq open the channel and add the Squeak bot from its profile, and check the connection has the Channels.UPDATE scope."
          : "Cliq would not turn threads on. Turn them on for the channel in Cliq.",
      };
    } catch (error) {
      logger.warn("cliq mirror repair failed");
      return {
        ok: false,
        reason:
          error instanceof BridgeError
            ? `${error.message}. Press Check to see which step is missing.`
            : "Could not repair the channel.",
      };
    } finally {
      db.close();
    }
  }

  async unbind(pondId: string): Promise<MirrorOutcome> {
    const db = this.openDb();
    if (!db) return { ok: false, reason: "That Pond is not linked." };
    try {
      const store = new MirrorStore(db as never);
      const existing = store.getBinding(pondId, CLIQ_PLATFORM);
      if (!existing) return { ok: false, reason: "That Pond is not linked." };
      store.removeBinding(pondId, CLIQ_PLATFORM);
      let name = "";
      try {
        name = parseCliqTarget(existing.target).unique;
      } catch {
        // a hand-made binding
      }
      return {
        ok: true,
        message: `Stopped mirroring. The Cliq channel${name ? ` ${name}` : ""} is still in Cliq; delete it there if you no longer want it.`,
      };
    } finally {
      db.close();
    }
  }
}
