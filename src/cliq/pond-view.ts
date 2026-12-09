import fs from "node:fs";
import path from "node:path";

import Database from "better-sqlite3";

import { MirrorStore } from "../mirror/mirror-store.js";
import { readEnvValues } from "../squeak/channels-setup.js";
import { CLIQ_PLATFORM } from "./cliq-mirror.js";
import { parseCliqTarget } from "./cliq-mirror-adapter.js";
import { parseCliqWebhookUrl } from "./client.js";
import type { DeadLetterSummary } from "./cliq-inbound.js";
import type { CliqMirrorSetup, MirrorOutcome } from "./mirror-setup.js";

/**
 * One Pond's Cliq controls, as the Mac's rail popout draws them (`GET /control/cliq/pond?pondId=`). Everything here is
 * computed in the daemon: the screen shows these fields and decides nothing. Linking and unlinking go through
 * `CliqMirrorSetup` (the same path the setup wizard uses); pausing flips the binding's `enabled` flag, which the Room
 * mirror already honours. Nothing here is a key, a URL with one, or message text.
 */
export interface CliqPondView {
  pondId: string;
  /** The webhook, the owner's Zoho id and the relay secret are saved: a Pond can be linked. */
  setupDone: boolean;
  linked: boolean;
  /** Mirroring is switched off for this Pond (the channel stays, nothing is sent). */
  paused: boolean;
  channelName: string | null;
  /** The channel's name as people read it in Cliq ("Squeak StuTalk"), from the Pond's name; null when unknown. Cliq's own unique name (`channelName`) may carry a letter it added. */
  channelTitle: string | null;
  /** Where the channel opens in Cliq; null when not linked or the host is unknown. */
  openUrl: string | null;
  botInChannel: boolean;
  threadsOn: boolean | null;
  /** ISO time of the newest Room line mirrored out; null when none yet. */
  lastSyncAt: string | null;
  /** Sends queued for Cliq (it was unreachable); 0 when everything went out. */
  waitingToSend: number;
  /** Who is in the channel, when known. Empty when Squeak cannot tell cheaply. */
  people: Array<{ name: string; via: "linked" | "cliq" }>;
  /** The health rows, worded here (ok or what to fix); empty until linked. The screen draws them as they come. */
  status: Array<{ id: string; label: string; ok: boolean; fix: string | null; repair: boolean }>;
  /** The last action's plain-words failure for this Pond; cleared by the next action. */
  error: string | null;
}

export interface CliqPondViewsOptions {
  envPath: string;
  supportDir: string;
  mirrorSetup: Pick<CliqMirrorSetup, "bind" | "unbind" | "repair">;
  /** What the inbound journal could not show (dead letters). Null or absent: nothing to report. */
  deadLetters?: () => DeadLetterSummary | null;
}

const WEBHOOK_KEY = "SQUEAK_CLIQ_WEBHOOK_URL";
const OWNER_KEY = "SQUEAK_CLIQ_OWNER_ID";
const SECRET_KEY = "SQUEAK_CLIQ_RELAY_SECRET";
const MIRROR_STATE_FILE = "cliq-mirror-state.json";

export class CliqPondViews {
  private readonly errors = new Map<string, string>();

  constructor(private readonly o: CliqPondViewsOptions) {}

  /** True once a webhook is saved: the rail shows the Cliq icon (its popout finishes the setup when `setup()` is false). */
  started(): boolean {
    return Boolean(readEnvValues(this.o.envPath)[WEBHOOK_KEY]?.trim());
  }

  /** True when a Pond can be linked. */
  setup(): boolean {
    const env = readEnvValues(this.o.envPath);
    return Boolean(env[WEBHOOK_KEY]?.trim() && env[OWNER_KEY]?.trim() && env[SECRET_KEY]?.trim());
  }

  view(pondId: string): CliqPondView {
    const empty: CliqPondView = {
      pondId,
      setupDone: this.setup(),
      linked: false,
      paused: false,
      channelName: null,
      channelTitle: null,
      openUrl: null,
      botInChannel: false,
      threadsOn: null,
      lastSyncAt: null,
      waitingToSend: 0,
      people: [],
      status: [],
      error: this.errors.get(pondId) ?? null,
    };
    if (!pondId) return empty;
    const file = path.join(this.o.supportDir, "native.db");
    if (!fs.existsSync(file)) return empty;
    const db = new Database(file, { readonly: true });
    try {
      db.pragma("busy_timeout = 3000");
      // The tables are made by the mirror's own store; a Mac that never linked a Pond may not have them yet.
      const has = db.prepare(`SELECT 1 AS n FROM sqlite_master WHERE type = 'table' AND name = 'mirror_binding'`).get();
      if (!has) return empty;
      const row = db
        .prepare(`SELECT target, enabled FROM mirror_binding WHERE pond_id = ? AND platform = ?`)
        .get(pondId, CLIQ_PLATFORM) as { target: string; enabled: number } | undefined;
      if (!row) return empty;
      let target: { unique: string; chatId: string };
      try {
        target = parseCliqTarget(row.target);
      } catch {
        return empty;
      }
      const state = this.mirrorState();
      let pond: { name: string } | undefined;
      try {
        pond = db.prepare(`SELECT name FROM projects WHERE id = ?`).get(pondId) as { name: string } | undefined;
      } catch {
        // A db without Ponds (a test's): the title stays unknown.
      }
      const last = db
        .prepare(`SELECT MAX(created_at) AS at FROM mirror_message WHERE platform = ? AND pond_id = ?`)
        .get(CLIQ_PLATFORM, pondId) as { at: string | null };
      const waiting = db
        .prepare(`SELECT COUNT(*) AS n FROM mirror_outbox WHERE platform = ? AND pond_id = ?`)
        .get(CLIQ_PLATFORM, pondId) as { n: number };
      const botInChannel = Boolean(state.seen?.[target.chatId]);
      const threadsOn = state.threads?.[target.chatId] ?? null;
      const status: CliqPondView["status"] = [
        {
          id: "bot",
          label: "Squeak bot is in the channel",
          ok: botInChannel,
          fix: "Squeak can add the bot for you.",
          repair: true,
        },
        ...(threadsOn === null
          ? []
          : [
              {
                id: "threads",
                label: "Threads are on",
                ok: threadsOn,
                fix: "Squeak can turn threads on for you.",
                repair: true,
              },
            ]),
        {
          id: "queue",
          label: waiting.n === 0 ? "Nothing waiting to send" : `${waiting.n} waiting to send`,
          ok: waiting.n === 0,
          fix: "Cliq could not be reached. Squeak keeps trying.",
          repair: false,
        },
        ...this.notShown(),
      ];
      return {
        ...empty,
        status,
        linked: true,
        paused: row.enabled !== 1,
        channelName: target.unique,
        channelTitle: pond?.name ? `Squeak ${pond.name}`.slice(0, 50) : null,
        openUrl: this.channelUrl(target.unique),
        botInChannel,
        threadsOn,
        lastSyncAt: iso(last.at),
        waitingToSend: waiting.n,
      };
    } catch {
      return empty;
    } finally {
      db.close();
    }
  }

  link(pondId: string): Promise<CliqPondView> {
    return this.act(pondId, () => this.o.mirrorSetup.bind(pondId));
  }

  unlink(pondId: string): Promise<CliqPondView> {
    return this.act(pondId, () => this.o.mirrorSetup.unbind(pondId));
  }

  /** Adds the bot to the linked channel and turns threads on (the popout's Fix button). */
  repair(pondId: string): Promise<CliqPondView> {
    return this.act(pondId, () => this.o.mirrorSetup.repair(pondId));
  }

  pause(pondId: string, paused: boolean): Promise<CliqPondView> {
    return this.act(pondId, async () => {
      const file = path.join(this.o.supportDir, "native.db");
      if (!pondId || !fs.existsSync(file)) return { ok: false, reason: "That Pond is not linked." };
      const db = new Database(file);
      try {
        db.pragma("busy_timeout = 3000");
        const store = new MirrorStore(db as never);
        const binding = store.getBinding(pondId, CLIQ_PLATFORM);
        if (!binding) return { ok: false, reason: "That Pond is not linked." };
        store.setBinding({ ...binding, enabled: !paused });
        return { ok: true, message: paused ? "Paused." : "Mirroring again." };
      } finally {
        db.close();
      }
    });
  }

  private async act(pondId: string, run: () => Promise<MirrorOutcome>): Promise<CliqPondView> {
    this.errors.delete(pondId);
    try {
      const outcome = await run();
      if (!outcome.ok) this.errors.set(pondId, outcome.reason);
    } catch {
      this.errors.set(pondId, "Something went wrong. Try again.");
    }
    return this.view(pondId);
  }

  /** The Diagnostics row for Cliq messages that reached the Mac and could not be shown, with why; none when all were. */
  private notShown(): CliqPondView["status"] {
    let dead: DeadLetterSummary | null;
    try {
      dead = this.o.deadLetters?.() ?? null;
    } catch {
      dead = null;
    }
    if (!dead?.label) return [];
    return [
      {
        id: "not-shown",
        label: dead.label,
        ok: false,
        fix: "These are kept so nothing is lost without a reason.",
        repair: false,
      },
    ];
  }

  private channelUrl(unique: string): string | null {
    try {
      const hook = readEnvValues(this.o.envPath)[WEBHOOK_KEY]?.trim();
      if (!hook) return null;
      return `https://${parseCliqWebhookUrl(hook).hostname}/channels/${encodeURIComponent(unique)}`;
    } catch {
      return null;
    }
  }

  private mirrorState(): { seen?: Record<string, string>; threads?: Record<string, boolean> } {
    try {
      const value = JSON.parse(fs.readFileSync(path.join(this.o.supportDir, MIRROR_STATE_FILE), "utf8")) as unknown;
      return typeof value === "object" && value !== null ? value : {};
    } catch {
      return {};
    }
  }
}

/**
 * Whether a Pond has a switched-on Cliq channel binding, read from the session host's `native.db` (where the bindings
 * live), fresh at each ask: the Room announces a Need in the channel itself, so the daemon sends no second DM for it.
 * False when there is no database or no such table yet (nothing is mirrored).
 */
export function cliqChannelMirrored(supportDir: string): (pondId: string) => boolean {
  return (pondId) => {
    const file = path.join(supportDir, "native.db");
    if (!pondId || !fs.existsSync(file)) return false;
    let db: InstanceType<typeof Database> | null = null;
    try {
      db = new Database(file, { readonly: true, fileMustExist: true });
      db.pragma("busy_timeout = 1000");
      const row = db
        .prepare("SELECT enabled FROM mirror_binding WHERE pond_id = ? AND platform = ?")
        .get(pondId, CLIQ_PLATFORM) as { enabled: number } | undefined;
      return row?.enabled === 1;
    } catch {
      return false;
    } finally {
      db?.close();
    }
  };
}

/** SQLite's UTC `YYYY-MM-DD HH:MM:SS` as ISO; null for nothing or something unreadable. */
function iso(value: string | null | undefined): string | null {
  if (!value) return null;
  const t = Date.parse(`${value.replace(" ", "T")}Z`);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}
