import fs from "node:fs";
import path from "node:path";

import { readEnvValues } from "../squeak/channels-setup.js";
import { logger } from "../utils/logger.js";
import { registerSecret } from "../utils/log-redact.js";
import { botNameFrom } from "./cliq-bridge.js";
import { CliqWebhook, parseCliqWebhookUrl } from "./client.js";
import type { CliqHandlers } from "./handlers.js";
import { pieceVersionOf, type CliqInboxRecord } from "./inbox.js";
import type { CliqMirrorSetup } from "./mirror-setup.js";
import {
  CLIQ_MIRROR_CONNECTION,
  CLIQ_MIRROR_SCOPES,
  cliqHandlerBlocks,
  CLIQ_INCOMING_VERSION,
  cliqMirrorHandlerBlocks,
  setEnvValues,
} from "./setup.js";

/**
 * The Cliq setup wizard (Settings > Extensions > Zoho Cliq): ONE view the Mac draws and a few actions. The daemon decides
 * every step, every tick and every sentence; the Mac only draws (the contract is `.context/room-mirror/wizard-contract.md`).
 * The pieces' code holds the signing secret: it travels only on the token-gated control routes and is never logged.
 */

export const WIZARD_STEPS = [
  "welcome",
  "cliq",
  "bot",
  "botSettings",
  "token",
  "connection",
  "code",
  "you",
  "done",
] as const;
export type WizardStepId = (typeof WIZARD_STEPS)[number];
/** In the order the screen shows them. The Participation handler is third but never gates: it ticks when the bot joins a channel. */
export const PIECE_IDS = ["message", "incoming", "participation", "button", "reply"] as const;
export type PieceId = (typeof PIECE_IDS)[number];

/** The data centres as the screen names them; Canada's Cliq lives on `cliq.zohocloud.ca`. */
export const WIZARD_HOSTS = [
  "cliq.zoho.com",
  "cliq.zoho.in",
  "cliq.zoho.eu",
  "cliq.zoho.com.au",
  "cliq.zoho.jp",
  "cliq.zoho.ca",
  "cliq.zoho.sa",
  "cliq.zoho.uk",
] as const;

const realHost = (shown: string): string => (shown === "cliq.zoho.ca" ? "cliq.zohocloud.ca" : shown);
const shownHost = (real: string): string => (real === "cliq.zohocloud.ca" ? "cliq.zoho.ca" : real);

export interface WizardPiece {
  id: PieceId;
  title: string;
  /** The breadcrumb as one line (older clients). */
  where: string;
  /** The same path, one entry per crumb. */
  crumbs: string[];
  /** One sentence: what to do with the code. */
  lede: string;
  /** A sentence under the breadcrumb: how to find the place. */
  caption: string;
  /** The code. Contains the signing secret: never logged. */
  code: string;
  /** The real number of lines in `code`. */
  lines: number;
  /** A function piece names the function to create: label and value, each with its own Copy. */
  fields: Array<{ label: string; value: string }>;
  /** What ticks this piece, in a sentence. */
  tick: string;
  /** What the green check says once it is heard. */
  heardText: string;
  /** True for the Participation handler: the person may carry on before it ticks. */
  optional: boolean;
  heard: boolean;
  heardAt: string | null;
}

export interface WizardConnection {
  /** One call through the squeakmirror connection worked. */
  verified: boolean;
  checkedAt: string | null;
  error: string | null;
  /** The Incoming webhook handler is not pasted yet, so Squeak cannot check; the code step verifies it. */
  waitingForCode: boolean;
}

export interface WizardView {
  /** The first step not done; "done" when all are. */
  step: WizardStepId;
  /** Index into `pieces` of the first piece to do (the code step); the Participation handler never counts. */
  piece: number;
  steps: Array<{ id: WizardStepId; title: string; done: boolean; optional: boolean }>;
  cliqHost: string;
  cliqHosts: string[];
  bot: { name: string; description: string; uniqueName: string; openUrl: string; settings: string[] };
  key: {
    tokenSaved: boolean;
    tokenUrl: string;
    connection: { name: string; scopes: string[]; openUrl: string };
  };
  connection: WizardConnection;
  pieces: WizardPiece[];
  heardOwner: { name: string; email: string; org: string; cliqUserId: string; at: string } | null;
  owner: { name: string; email: string; cliqUserId: string } | null;
  /** Ponds are linked from the Pond's side rail now; kept for older clients. */
  ponds: Array<{
    pondId: string;
    pondName: string;
    linked: boolean;
    channelName: string | null;
    botInChannel: boolean;
    threadsOn: boolean | null;
  }>;
  /** The Done screen's rows: label ("Bot", "You", "Handlers", "Connection"), a sentence, and a fix when not ok. */
  status: Array<{ id: string; label: string; detail: string; ok: boolean; fix: string | null }>;
  busy: string | null;
  error: string | null;
}

interface HeardOwner {
  name: string;
  email: string;
  org: string;
  orgId: string;
  cliqUserId: string;
  at: string;
}

interface WizardState {
  /** The Welcome screen's Start was pressed. */
  welcomed?: boolean;
  /** Older state files: the data centre or bot name was set. */
  started?: boolean;
  hostPicked?: boolean;
  botMade?: boolean;
  /** The owner ticked the bot's two settings in Cliq. */
  botSettingsDone?: boolean;
  host?: string;
  uniqueName?: string;
  heard?: Partial<Record<PieceId, string>>;
  heardOwner?: HeardOwner;
  ownerName?: string;
  /** The setup test card's message id (canonical), so its Reply is told from any other. */
  testCard?: string;
  testCardAt?: number;
  helloAt?: number;
  /** The last `ping` through the squeakmirror connection. */
  connection?: { verified: boolean; checkedAt: string | null; error: string | null };
  pingAt?: number;
  /** The owner went on before the connection could be checked: the code step verifies it. */
  connectionLater?: boolean;
  /** The version of the Incoming Webhook handler last heard (`CLIQ_INCOMING_VERSION`); none means the old code. */
  incomingV?: number;
  /** The version last heard from the Button and Reply functions (`pieceVersionOf`); none means the old code. */
  pieceV?: Partial<Record<"button" | "reply", number>>;
  /** An install made before the wizard: its code step counts as done. */
  legacy?: boolean;
}

const STATE_FILE = "cliq-wizard.json";
const TEST_TAP = "setup-test";
const TEST_CARD_EVERY_MS = 90_000;
const HELLO_EVERY_MS = 15_000;
/** How often the connection is pinged while a setup step wants it; a ping can take a while to come back by the relay. */
const PING_EVERY_MS = 10_000;
const PING_IDLE_EVERY_MS = 60_000;
const BOT_NAME = /^[a-z0-9]{1,50}$/;
const TOKEN = /^[A-Za-z0-9._-]{8,300}$/;
const WEBHOOK_KEY = "SQUEAK_CLIQ_WEBHOOK_URL";
const OWNER_ID_KEY = "SQUEAK_CLIQ_OWNER_ID";
const OWNER_EMAIL_KEY = "SQUEAK_CLIQ_OWNER_EMAIL";
const CONNECTION_KEY = "SQUEAK_CLIQ_MIRROR_CONNECTION";
const RESTARTING = "Restarting the Squeak service…";

const TITLES: Record<WizardStepId, string> = {
  welcome: "Welcome",
  cliq: "Your Cliq",
  bot: "Create the bot",
  botSettings: "Bot settings",
  token: "Webhook token",
  connection: "Connection",
  code: "Handlers",
  you: "Is this you?",
  done: "Done",
};

const HANDLERS_PLACE = ["Bots & Tools", "Bots", "Squeak", "Edit Handlers"];
const FUNCTION_PLACE = ["Bots & Tools", "Functions", "Create Function"];

interface PieceCopy {
  title: string;
  crumbs: string[];
  lede: string;
  caption: string;
  fields?: Array<{ label: string; value: string }>;
  tick: string;
  heardText: string;
  optional?: boolean;
}

const PIECES: Record<PieceId, PieceCopy> = {
  message: {
    title: "Message handler",
    crumbs: [...HANDLERS_PLACE, "Message Handler"],
    lede: "Paste it into the Message Handler of your Squeak bot, replacing what is there.",
    caption: "Open the bot, choose Edit Handlers, then pick Message Handler. Clear the box before pasting.",
    tick: "Send the bot “hi” in Cliq.",
    heardText: "Heard your hi",
  },
  incoming: {
    title: "Incoming webhook handler",
    crumbs: [...HANDLERS_PLACE, "Incoming Webhook Handler"],
    lede: "Paste it into the Incoming Webhook Handler on the same page, then save.",
    caption: "Same Edit Handlers page as before; it is the next handler in the list.",
    tick: "Squeak sends the bot a test message when you save.",
    heardText: "Test message arrived",
  },
  participation: {
    title: "Participation handler",
    crumbs: [...HANDLERS_PLACE, "Participation Handler"],
    lede: "Paste it into the Participation Handler on the same page, then save.",
    caption: "Same Edit Handlers page; it is the handler for joining channels.",
    tick: "Ticks later, when the bot joins a channel. You can carry on.",
    heardText: "The bot joined a channel",
    optional: true,
  },
  button: {
    title: "Button function",
    crumbs: FUNCTION_PLACE,
    lede: "Create a function with the name and type below, then paste the code.",
    caption: "Choose Create Function at the top right, then fill in the name and type.",
    fields: [
      { label: "Function name", value: "squeakbutton" },
      { label: "Type", value: "Button" },
    ],
    tick: "Tap Yes on the test card Squeak just sent you.",
    heardText: "Heard your tap",
  },
  reply: {
    title: "Reply function",
    crumbs: FUNCTION_PLACE,
    lede: "Create one more function with the name and type below, then paste the code.",
    caption: "Same place as the last function. Pick the Form type this time.",
    fields: [
      { label: "Function name", value: "squeakreply" },
      { label: "Type", value: "Form" },
    ],
    tick: "Tap Reply on the test card, type anything and send it.",
    heardText: "Heard your reply",
  },
};

/** Which piece wrote a record: its own `src` when it has one, else by the record's kind (handlers pasted before `src`). */
export function pieceOf(record: Pick<CliqInboxRecord, "kind" | "src">): PieceId | null {
  switch (record.src) {
    case "message":
      return "message";
    case "participation":
      return "participation";
    case "incoming":
      return "incoming";
    case "squeakbutton":
      return "button";
    case "squeakreply":
      return "reply";
    default:
  }
  switch (record.kind) {
    case "message":
      return "message";
    case "button":
      return "button";
    case "reply":
      return "reply";
    case "room":
    case "joined":
      return "participation";
    default:
      return null;
  }
}

/** The part of a Zoho Cliq host's data centre a Mac's cloud address names (`.in`, `.eu`, ...): the likeliest Cliq host. */
export function hostFromCloudUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const host = new URL(url).hostname;
    for (const [suffix, cliq] of [
      [".com.au", "cliq.zoho.com.au"],
      [".in", "cliq.zoho.in"],
      [".eu", "cliq.zoho.eu"],
      [".jp", "cliq.zoho.jp"],
      [".ca", "cliq.zoho.ca"],
      [".sa", "cliq.zoho.sa"],
      [".com", "cliq.zoho.com"],
    ] as const) {
      if (host.endsWith(suffix)) return cliq;
    }
  } catch {
    // Not a URL.
  }
  return null;
}

export interface CliqWizardOptions {
  envPath: string;
  supportDir: string;
  handlers: Pick<CliqHandlers, "relaySettings" | "ensure" | "regenerate" | "view">;
  mirrorSetup: Pick<CliqMirrorSetup, "view" | "bind" | "unbind" | "ping" | "hello" | "legacyEvidence">;
  /** The Mac's cloud address, to guess the data centre from. */
  cloudUrl: () => string | null;
  /** The daemon restarts a moment after this (it reads `.env` only at start). */
  restart: () => void;
  now?: () => number;
  fetch?: typeof fetch;
}

export class CliqWizard {
  private error: string | null = null;
  private restarting = false;
  private pinging = false;

  constructor(private readonly o: CliqWizardOptions) {}

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  // ---- state --------------------------------------------------------------------------------------------------------

  private statePath(): string {
    return path.join(this.o.supportDir, STATE_FILE);
  }

  private readState(): WizardState {
    const env = readEnvValues(this.o.envPath);
    try {
      const value = JSON.parse(fs.readFileSync(this.statePath(), "utf8")) as WizardState;
      if (typeof value === "object" && value !== null) return value;
    } catch {
      // No file yet.
    }
    // An install made before the wizard: everything it did counts, nothing is asked again.
    if (env[WEBHOOK_KEY]?.trim() && env[OWNER_ID_KEY]?.trim()) {
      const evidence = this.o.mirrorSetup.legacyEvidence();
      const tap = this.o.handlers.view().lastTapAt;
      const heard: Partial<Record<PieceId, string>> = {
        ...(tap ? { message: tap } : {}),
        ...(evidence.participationAt ? { participation: evidence.participationAt } : {}),
        ...(evidence.checkOk ? { incoming: new Date(this.now()).toISOString() } : {}),
      };
      const state: WizardState = {
        welcomed: true,
        hostPicked: true,
        botMade: true,
        botSettingsDone: true,
        legacy: true,
        heard,
      };
      this.writeState(state);
      return state;
    }
    return {};
  }

  private writeState(state: WizardState): void {
    try {
      fs.writeFileSync(this.statePath(), JSON.stringify(state), { mode: 0o600 });
    } catch {
      // A missing note must never stop an answer.
    }
  }

  private update(change: (state: WizardState) => WizardState): void {
    this.writeState(change(this.readState()));
  }

  // ---- what Cliq tells us -------------------------------------------------------------------------------------------

  /**
   * Every signed record, first. Marks the piece that wrote it as heard, learns who said hi, and consumes what only setup
   * should see: setup's own test taps, and (until an owner is confirmed) every message.
   */
  observe(record: CliqInboxRecord): boolean {
    const piece = record.kind === "result" && record.src !== "incoming" ? null : pieceOf(record);
    const env = readEnvValues(this.o.envPath);
    const ownerSet = Boolean(env[OWNER_ID_KEY]?.trim() && env[OWNER_EMAIL_KEY]?.trim());
    const at = new Date(this.now()).toISOString();
    const state = this.readState();
    const next: WizardState = { ...state, heard: { ...state.heard } };
    if (piece === "incoming") {
      // A result from the old Incoming Webhook code (no `v`) proves nothing about the new one: paste it again.
      if ((record.v ?? 0) >= CLIQ_INCOMING_VERSION) {
        next.heard!.incoming = at;
        next.incomingV = record.v ?? CLIQ_INCOMING_VERSION;
      }
    } else if (piece === "button" || piece === "reply") {
      // A tap or reply from the old function code proves nothing about the new one: paste it again.
      const v = pieceVersionOf(record);
      if (v >= CLIQ_INCOMING_VERSION) {
        next.heard![piece] = at;
        next.pieceV = { ...state.pieceV, [piece]: v };
      }
    } else if (piece) next.heard![piece] = at;
    let consumed = false;
    if (record.kind === "message" && !ownerSet && record.userId) {
      const name = [record.name, record.lastName].filter(Boolean).join(" ").trim() || "Someone";
      const domain = record.email?.split("@")[1] ?? "";
      next.heardOwner = {
        name,
        email: record.email ?? "",
        org: domain || (record.orgId ? `Zoho organisation ${record.orgId}` : ""),
        orgId: record.orgId ?? "",
        cliqUserId: record.userId,
        at,
      };
      consumed = true;
    }
    if (record.kind === "button" && record.arg === TEST_TAP) consumed = true;
    if (record.kind === "reply" && state.testCard && record.msgid === state.testCard) consumed = true;
    if (piece || next.heardOwner !== state.heardOwner) this.writeState(next);
    return consumed || !ownerSet;
  }

  // ---- the view -----------------------------------------------------------------------------------------------------

  private currentHost(env: Record<string, string>, state: WizardState): string {
    const hook = env[WEBHOOK_KEY]?.trim();
    if (hook) {
      try {
        return shownHost(parseCliqWebhookUrl(hook).hostname);
      } catch {
        // A bad saved URL: fall through to the picked one.
      }
    }
    return state.host ?? hostFromCloudUrl(this.o.cloudUrl()) ?? "cliq.zoho.com";
  }

  private uniqueName(env: Record<string, string>, state: WizardState): string {
    const hook = env[WEBHOOK_KEY]?.trim();
    if (hook) {
      try {
        return botNameFrom(hook);
      } catch {
        // Fall through.
      }
    }
    return state.uniqueName ?? "squeak";
  }

  async view(): Promise<WizardView> {
    const env = readEnvValues(this.o.envPath);
    const state = this.readState();
    const host = this.currentHost(env, state);
    const unique = this.uniqueName(env, state);
    const connectionName = this.connectionName(env);
    const tokenSaved = Boolean(env[WEBHOOK_KEY]?.trim());
    const ownerId = env[OWNER_ID_KEY]?.trim() ?? "";
    const ownerEmail = env[OWNER_EMAIL_KEY]?.trim() ?? "";
    const ownerSet = Boolean(ownerId && ownerEmail);

    const settings = this.o.handlers.relaySettings();
    let code: Record<PieceId, string> = { message: "", participation: "", incoming: "", button: "", reply: "" };
    if (settings) {
      try {
        const own = cliqHandlerBlocks(settings);
        const mirror = cliqMirrorHandlerBlocks(settings, {
          bot: unique,
          connection: connectionName,
          cliqHost: realHost(host),
        });
        code = {
          message: own.message,
          participation: mirror.participation,
          incoming: mirror.incoming,
          button: own.squeakbutton,
          reply: own.squeakreply,
        };
      } catch {
        // A name the generator refuses: no code; the screen says what is missing.
      }
    }
    const pieces: WizardPiece[] = PIECE_IDS.map((id) => {
      // The Incoming Webhook code changed (results now travel on the relay): a handler heard before that must be pasted again.
      const stale = !this.pieceCurrent(state, id);
      const at = stale ? null : (state.heard?.[id] ?? null);
      const copy = PIECES[id];
      return {
        id,
        title: copy.title,
        where: copy.crumbs.join(" › "),
        crumbs: [...copy.crumbs],
        lede: copy.lede,
        caption: copy.caption,
        code: code[id],
        lines: code[id] ? code[id].split("\n").length : 0,
        fields: (copy.fields ?? []).map((f) => ({ ...f })),
        tick: copy.tick,
        heardText: copy.heardText,
        optional: copy.optional === true,
        heard: at !== null,
        heardAt: at,
      };
    });
    // The Participation handler cannot be heard before the bot is in a channel, so it never gates the code step.
    const gating = pieces.filter((p) => !p.optional);
    const allHeard = gating.every((p) => p.heard);
    const firstToDo = pieces.findIndex((p) => !p.optional && !p.heard);
    const pieceIndex = firstToDo === -1 ? pieces.length - 1 : firstToDo;

    const incomingOk = this.incomingHeard(state);
    const conn = state.connection ?? { verified: false, checkedAt: null, error: null };
    const done: Record<WizardStepId, boolean> = {
      welcome: Boolean(state.welcomed || state.started) || tokenSaved,
      cliq: Boolean(state.hostPicked || state.started) || tokenSaved,
      bot: Boolean(state.botMade) || tokenSaved,
      botSettings: Boolean(state.botSettingsDone) || tokenSaved,
      token: tokenSaved,
      connection: conn.verified || Boolean(state.connectionLater) || Boolean(state.legacy),
      code: allHeard || Boolean(state.legacy),
      you: ownerSet,
      done: false,
    };
    const order = WIZARD_STEPS.filter((id) => id !== "done");
    done.done = order.every((id) => done[id]);
    const step: WizardStepId = order.find((id) => !done[id]) ?? "done";

    if (tokenSaved && (step === "connection" || step === "code")) this.listen(state);
    if (tokenSaved && incomingOk && !conn.verified && ["connection", "code", "you", "done"].includes(step)) {
      this.pingSoon(state, step === "connection" || step === "code" ? PING_EVERY_MS : PING_IDLE_EVERY_MS);
    }

    let ponds: WizardView["ponds"] = [];
    if (ownerSet) {
      const mirror = await this.o.mirrorSetup.view().catch(() => null);
      if (mirror) {
        ponds = [
          ...mirror.bindings.map((b) => ({
            pondId: b.pondId,
            pondName: b.pondName,
            linked: true,
            channelName: b.channelName,
            botInChannel: b.botInChannel,
            threadsOn: b.threads,
          })),
          ...mirror.ponds.map((p) => ({
            pondId: p.pondId,
            pondName: p.pondName,
            linked: false,
            channelName: null,
            botInChannel: false,
            threadsOn: null,
          })),
        ];
      }
    }

    const heardOwner = state.heardOwner
      ? {
          name: state.heardOwner.name,
          email: state.heardOwner.email,
          org: state.heardOwner.org,
          cliqUserId: state.heardOwner.cliqUserId,
          at: state.heardOwner.at,
        }
      : null;
    return {
      step,
      piece: pieceIndex,
      steps: WIZARD_STEPS.map((id) => ({ id, title: TITLES[id], done: done[id], optional: false })),
      cliqHost: host,
      cliqHosts: [...WIZARD_HOSTS],
      bot: {
        name: "Squeak",
        description: "Squeak, my coding agents' pager",
        uniqueName: unique,
        openUrl: `https://${realHost(host)}`,
        settings: ["Listen to messages", "Allow users to add this bot to any channel"],
      },
      key: {
        tokenSaved,
        tokenUrl: "Cliq › Bots & Tools › Webhook Tokens › Generate",
        connection: { name: connectionName, scopes: [...CLIQ_MIRROR_SCOPES], openUrl: `https://${realHost(host)}` },
      },
      connection: {
        verified: conn.verified,
        checkedAt: conn.checkedAt,
        error: conn.verified ? null : conn.error,
        waitingForCode: !incomingOk && !conn.verified,
      },
      pieces,
      heardOwner: !ownerSet ? heardOwner : null,
      owner: ownerSet ? { name: state.ownerName ?? "", email: ownerEmail, cliqUserId: ownerId } : null,
      ponds,
      status: this.status({ tokenSaved, host, pieces, ownerSet, ownerEmail, state, conn, connectionName }),
      busy: this.restarting ? RESTARTING : null,
      error: this.error,
    };
  }

  private connectionName(env: Record<string, string>): string {
    const name = env[CONNECTION_KEY]?.trim();
    return name && /^[A-Za-z0-9._-]+$/.test(name) ? name : CLIQ_MIRROR_CONNECTION;
  }

  /** While the connection or code step is open: ask the Incoming Webhook handler to say hello, and send the button and reply test card. */
  private listen(state: WizardState): void {
    const now = this.now();
    if (!this.incomingHeard(state) && now - (state.helloAt ?? 0) > HELLO_EVERY_MS) {
      this.update((s) => ({ ...s, helloAt: now }));
      void this.o.mirrorSetup.hello().then((ok) => {
        if (ok) this.markHeard("incoming");
      });
    }
    if (state.heard?.message && (!this.pieceCurrent(state, "button") || !this.pieceCurrent(state, "reply"))) {
      void this.testCard(state);
    }
  }

  /**
   * Verifies the squeakmirror connection for real: a signed `ping` through the Incoming Webhook handler (the result comes
   * back by the relay). Never more often than `every`, and never two at once; the answer lands in the state file.
   */
  private pingSoon(state: WizardState, every: number): void {
    if (this.pinging || this.now() - (state.pingAt ?? 0) < every) return;
    void this.pingNow();
  }

  private async pingNow(): Promise<void> {
    if (this.pinging) return;
    this.pinging = true;
    this.update((s) => ({ ...s, pingAt: this.now() }));
    const name = this.connectionName(readEnvValues(this.o.envPath));
    let verified: boolean | null = null;
    let error: string | null = null;
    try {
      const result = await this.o.mirrorSetup.ping();
      if (result.ok && result.connection === true) verified = true;
      else if (result.ok && result.connection === false) {
        verified = false;
        error = `The handler answered, but the ${name} connection did not work. Check its name, that it is connected, and its six scopes.`;
      } else if (result.ok) {
        error = "The handler answered, but not about the connection. Paste the Incoming webhook handler again.";
      } else {
        error = "Squeak could not reach the Incoming webhook handler. Check that it is pasted and saved.";
      }
    } catch {
      error = "Squeak could not reach the Incoming webhook handler. Check that it is pasted and saved.";
    } finally {
      this.pinging = false;
    }
    const at = new Date(this.now()).toISOString();
    this.update((s) => {
      const was = s.connection?.verified === true;
      // A verified connection stays verified unless the handler itself says it stopped working.
      const nowVerified = verified === null ? was : verified;
      return { ...s, connection: { verified: nowVerified, checkedAt: at, error: nowVerified ? null : error } };
    });
  }

  /** False when the piece's last heard record came from Deluge older than `CLIQ_INCOMING_VERSION` (paste it again). */
  private pieceCurrent(state: WizardState, id: PieceId): boolean {
    if (id === "incoming") return (state.incomingV ?? 0) >= CLIQ_INCOMING_VERSION;
    if (id === "button" || id === "reply") return (state.pieceV?.[id] ?? 0) >= CLIQ_INCOMING_VERSION;
    return true;
  }

  private incomingHeard(state: WizardState): boolean {
    return Boolean(state.heard?.incoming) && (state.incomingV ?? 0) >= CLIQ_INCOMING_VERSION;
  }

  private markHeard(piece: PieceId): void {
    this.update((s) => ({
      ...s,
      heard: { ...s.heard, [piece]: new Date(this.now()).toISOString() },
      ...(piece === "incoming" ? { incomingV: CLIQ_INCOMING_VERSION } : {}),
    }));
  }

  /** A card with two buttons, so the Button and Reply functions are used once. Needs the email of whoever said hi. */
  private async testCard(state: WizardState): Promise<void> {
    const env = readEnvValues(this.o.envPath);
    const hook = env[WEBHOOK_KEY]?.trim();
    const email = env[OWNER_EMAIL_KEY]?.trim() || state.heardOwner?.email;
    if (!hook || !email || this.now() - (state.testCardAt ?? 0) < TEST_CARD_EVERY_MS) return;
    this.update((s) => ({ ...s, testCardAt: this.now() }));
    try {
      const webhook = new CliqWebhook(hook, this.o.fetch ? { fetch: this.o.fetch } : {});
      const fn = { name: "squeakbutton", owner: email };
      const id = await webhook.post(
        "**Squeak setup check**\nTap **Check**, then **Reply** and send something. Each one ticks in Squeak.",
        {
          buttons: [
            { label: "Check", key: TEST_TAP, function: fn },
            { label: "Reply", key: "reply", function: fn },
          ],
        },
      );
      if (id) this.update((s) => ({ ...s, testCard: id }));
    } catch {
      logger.warn("cliq setup test card failed");
    }
  }

  private status(d: {
    tokenSaved: boolean;
    host: string;
    pieces: WizardPiece[];
    ownerSet: boolean;
    ownerEmail: string;
    state: WizardState;
    conn: { verified: boolean; error: string | null };
    connectionName: string;
  }): WizardView["status"] {
    const gating = d.pieces.filter((p) => !p.optional);
    const missing = gating.filter((p) => !p.heard).map((p) => p.title.toLowerCase());
    const handlers = this.o.handlers.view();
    const heardCount = d.pieces.filter((p) => p.heard).length;
    const out: WizardView["status"] = [];
    out.push({
      id: "bot",
      label: "Bot",
      detail: `Squeak on ${d.host}`,
      ok: d.tokenSaved,
      fix: !d.tokenSaved
        ? "Paste the bot's webhook token (step 5)."
        : handlers.registerError
          ? "Squeak's cloud could not set up Cliq. Open the setup again in a moment."
          : null,
    });
    out.push({
      id: "you",
      label: "You",
      detail: d.ownerSet ? [d.state.ownerName, d.ownerEmail].filter(Boolean).join(", ") : "Not confirmed yet",
      ok: d.ownerSet,
      fix: d.ownerSet ? null : "Send the bot hi in Cliq, then confirm it is you (step 8).",
    });
    const participationHeard = d.pieces.find((p) => p.id === "participation")?.heard === true;
    out.push({
      id: "handlers",
      label: "Handlers",
      detail: `${heardCount} of ${d.pieces.length} ticked.${participationHeard ? "" : " The last ticks when the bot joins a channel."}`,
      ok: missing.length === 0,
      fix:
        missing.length > 0
          ? `Squeak has not heard the ${missing.join(", ")} lately. Paste it again from step 7.`
          : null,
    });
    out.push({
      id: "connection",
      label: "Connection",
      detail: d.connectionName,
      ok: d.conn.verified,
      fix: d.conn.verified
        ? null
        : (d.conn.error ??
          "Squeak has not checked the connection yet. It does once the Incoming webhook handler is pasted."),
    });
    return out;
  }

  // ---- actions ------------------------------------------------------------------------------------------------------

  private async act(run: () => Promise<void> | void): Promise<WizardView> {
    this.error = null;
    try {
      await run();
    } catch (error) {
      // Never the error's text: it could carry code or a token.
      logger.warn("cliq wizard action failed", { error: error instanceof Error ? error.name : "error" });
      this.error = "Squeak couldn't do that. Try again in a moment.";
    }
    return this.view();
  }

  host(request: unknown): Promise<WizardView> {
    return this.act(() => {
      const value = (request as { cliqHost?: unknown } | null)?.cliqHost;
      if (typeof value !== "string" || !(WIZARD_HOSTS as readonly string[]).includes(value)) {
        this.error = "That is not one of Cliq's data centres.";
        return;
      }
      const env = readEnvValues(this.o.envPath);
      if (env[WEBHOOK_KEY]?.trim() && this.currentHost(env, this.readState()) !== value) {
        this.error = `Squeak already has a token for ${this.currentHost(env, this.readState())}. Disconnect Cliq first to change the data centre.`;
        return;
      }
      this.update((s) => ({ ...s, host: value, hostPicked: true, welcomed: true }));
    });
  }

  bot(request: unknown): Promise<WizardView> {
    return this.act(() => {
      const raw = (request as { uniqueName?: unknown } | null)?.uniqueName;
      const name = typeof raw === "string" ? raw.trim().toLowerCase() : "";
      if (!BOT_NAME.test(name)) {
        this.error = "A bot's unique name is lowercase letters and digits only.";
        return;
      }
      const env = readEnvValues(this.o.envPath);
      const hook = env[WEBHOOK_KEY]?.trim();
      this.update((s) => ({ ...s, uniqueName: name, botMade: true, welcomed: true, hostPicked: true }));
      if (hook && this.uniqueName(env, {}) !== name) {
        // The token is kept; only the bot's name in the address changes.
        const url = parseCliqWebhookUrl(hook);
        url.pathname = url.pathname.replace(/\/bots\/[^/]+\//, `/bots/${name}/`);
        registerSecret(url.toString());
        setEnvValues(this.o.envPath, { [WEBHOOK_KEY]: url.toString() });
        this.restartSoon();
      }
    });
  }

  token(request: unknown): Promise<WizardView> {
    return this.act(async () => {
      const raw = (request as { token?: unknown } | null)?.token;
      const token = typeof raw === "string" ? raw.trim() : "";
      if (!TOKEN.test(token)) {
        this.error = "That doesn't look like a webhook token. Copy it again from Cliq.";
        return;
      }
      const env = readEnvValues(this.o.envPath);
      const state = this.readState();
      const url = `https://${realHost(this.currentHost(env, state))}/api/v2/bots/${this.uniqueName(env, state)}/message?zapikey=${token}`;
      try {
        parseCliqWebhookUrl(url);
      } catch {
        this.error = "That doesn't look like a webhook token. Copy it again from Cliq.";
        return;
      }
      registerSecret(token);
      registerSecret(url);
      setEnvValues(this.o.envPath, { [WEBHOOK_KEY]: url });
      this.update((s) => ({ ...s, welcomed: true, hostPicked: true, botMade: true, botSettingsDone: true }));
      await this.o.handlers.ensure(true);
      const relayed = readEnvValues(this.o.envPath);
      if (relayed.SQUEAK_CLIQ_RELAY_ID?.trim() && relayed.SQUEAK_CLIQ_RELAY_SECRET?.trim()) {
        this.restartSoon();
        return;
      }
      // An own-cloud Mac: make the relay (this restarts the daemon itself).
      const made = await this.o.handlers.regenerate();
      if (!made.ok) this.error = made.reason;
      else this.restarting = true;
    });
  }

  owner(request: unknown): Promise<WizardView> {
    return this.act(() => {
      const confirm = (request as { confirm?: unknown } | null)?.confirm;
      const state = this.readState();
      if (confirm !== true) {
        this.update((s) => {
          const { heardOwner: _dropped, ...rest } = s;
          void _dropped;
          return rest;
        });
        return;
      }
      const heard = state.heardOwner;
      if (!heard) {
        this.error = "Squeak has not heard anyone say hi yet.";
        return;
      }
      if (!heard.email) {
        this.error = "Squeak heard the hi but not the email. Paste the Message handler again, then say hi again.";
        return;
      }
      // The id is the one in the signed record; the email came with it and is never used on its own.
      registerSecret(heard.cliqUserId);
      registerSecret(heard.email);
      setEnvValues(this.o.envPath, { [OWNER_ID_KEY]: heard.cliqUserId, [OWNER_EMAIL_KEY]: heard.email });
      this.update((s) => {
        const { heardOwner: _dropped, ...rest } = s;
        void _dropped;
        return { ...rest, ownerName: heard.name };
      });
      this.restartSoon();
    });
  }

  pondLink(request: unknown): Promise<WizardView> {
    return this.act(async () => {
      const outcome = await this.o.mirrorSetup.bind(pondIdOf(request));
      if (!outcome.ok) this.error = outcome.reason;
    });
  }

  pondUnlink(request: unknown): Promise<WizardView> {
    return this.act(async () => {
      const outcome = await this.o.mirrorSetup.unbind(pondIdOf(request));
      if (!outcome.ok) this.error = outcome.reason;
    });
  }

  /** The old "Bring a Pond in" step is gone (Ponds link from the Pond's side rail); this only answers old clients. */
  pondsSkip(): Promise<WizardView> {
    return this.act(() => undefined);
  }

  /** Welcome's Start. */
  start(): Promise<WizardView> {
    return this.act(() => this.update((s) => ({ ...s, welcomed: true })));
  }

  /** The owner ticked the bot's two settings in Cliq (`{ done: true }`; `false` takes it back). */
  botSettings(request: unknown): Promise<WizardView> {
    return this.act(() => {
      const done = (request as { done?: unknown } | null)?.done !== false;
      this.update((s) => ({ ...s, botSettingsDone: done }));
    });
  }

  /** The owner went on before the connection could be checked (`{ later: true }`): the code step verifies it. */
  connection(request: unknown): Promise<WizardView> {
    return this.act(() => {
      const later = (request as { later?: unknown } | null)?.later !== false;
      this.update((s) => ({ ...s, connectionLater: later }));
    });
  }

  check(): Promise<WizardView> {
    return this.act(async () => {
      if (await this.o.mirrorSetup.hello()) this.markHeard("incoming");
      const state = this.readState();
      if (state.heard?.message && (!this.pieceCurrent(state, "button") || !this.pieceCurrent(state, "reply"))) {
        await this.testCard({ ...state, testCardAt: 0 });
      }
      if (this.incomingHeard(this.readState())) await this.pingNow();
    });
  }

  disconnect(): Promise<WizardView> {
    return this.act(async () => {
      const mirror = await this.o.mirrorSetup.view().catch(() => null);
      for (const binding of mirror?.bindings ?? []) await this.o.mirrorSetup.unbind(binding.pondId);
      removeEnvKeys(this.o.envPath, [WEBHOOK_KEY, OWNER_ID_KEY, OWNER_EMAIL_KEY]);
      fs.rmSync(this.statePath(), { force: true });
      this.restartSoon();
    });
  }

  private restartSoon(): void {
    this.restarting = true;
    this.o.restart();
  }
}

function pondIdOf(request: unknown): string {
  const id = (request as { pondId?: unknown } | null)?.pondId;
  return typeof id === "string" ? id.slice(0, 200) : "";
}

/** Drops these keys' lines from the env file; every other line is kept as it was. */
function removeEnvKeys(envPath: string, keys: string[]): void {
  if (!fs.existsSync(envPath)) return;
  const kept = fs
    .readFileSync(envPath, "utf8")
    .split("\n")
    .filter((line) => {
      const key = /^\s*([A-Z0-9_]+)=/.exec(line)?.[1];
      return !(key && keys.includes(key));
    });
  fs.writeFileSync(envPath, kept.join("\n"), { mode: 0o600 });
  fs.chmodSync(envPath, 0o600);
}
