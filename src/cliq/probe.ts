import fs from "node:fs";
import path from "node:path";

import { logger } from "../utils/logger.js";
import { BridgeError, type BridgeTiming, type CliqBridge } from "./cliq-bridge.js";
import { cliqTarget, parseCliqTarget } from "./cliq-mirror-adapter.js";
import { CLIQ_BUTTON_FUNCTION } from "./channel.js";
import { cliqButtonsPayload } from "./client.js";
import type { CliqInboxRecord } from "./inbox.js";
import { canonicalMessageId } from "./inbox.js";
import type { HandlerContract } from "./handler-contract.js";

/** The channel the probe posts in: made once, kept (never a Pond's). */
const PROBE_CHANNEL_NAME = "Squeak probe";
const PROBE_FILE = "cliq-probe.json";
const TAP_WAIT_MS = 60_000;
const TAP_PREFIX = "probe:";

export interface ProbeView {
  running: boolean;
  /** The run finished (passed or not); `lines` is the whole report. */
  done: boolean;
  /** True when every check passed: handlers current, a 3-op batch ran, the button is on the card, the tap came back. */
  pass: boolean | null;
  lines: string[];
}

export interface CliqProbeOptions {
  supportDir: string;
  /** The bridge for the saved settings, or null while Cliq is not set up. */
  bridge: () => CliqBridge | null;
  contract: Pick<HandlerContract, "view">;
  /** The owner's email: Cliq wants it on a card button's function. */
  ownerEmail: () => string | null;
  now?: () => number;
  tapWaitMs?: number;
}

/**
 * `squeakd cliq probe`: the live check the owner runs. It reports whether each pasted handler is the current one, posts a
 * three-post batch into the "Squeak probe" channel (one of the posts a card with a button), times it, reads the
 * channel's history back to see whether the card really carries its button, then waits for the owner's tap and reports
 * whether it came back. Done means the owner saw the card in Cliq and tapped it. Nothing here runs unless asked: the
 * daemon's control route starts it, never a test, never a timer.
 */
export class CliqProbe {
  private lines: string[] = [];
  private running = false;
  private done = false;
  private pass: boolean | null = null;
  private token = "";
  private tapped: number | null = null;
  private readonly now: () => number;

  constructor(private readonly o: CliqProbeOptions) {
    this.now = o.now ?? Date.now;
  }

  view(): ProbeView {
    return { running: this.running, done: this.done, pass: this.pass, lines: [...this.lines] };
  }

  /** Starts a run unless one is going; answers the view either way. */
  start(): ProbeView {
    if (!this.running) {
      this.running = true;
      this.done = false;
      this.pass = null;
      this.lines = [];
      this.tapped = null;
      this.token = Math.random().toString(36).slice(2, 10);
      void this.run().catch((error) => {
        logger.warn("cliq probe failed", { error: error instanceof Error ? error.message : String(error) });
        this.say(`The probe stopped: ${error instanceof BridgeError ? error.message : "an unexpected error"}.`);
        this.finish(false);
      });
    }
    return this.view();
  }

  /** The probe card's tap. True when it was one (so nothing else acts on it). */
  observe(record: CliqInboxRecord): boolean {
    if (!this.running || record.kind !== "button" || record.arg !== `${TAP_PREFIX}${this.token}`) return false;
    this.tapped ??= this.now();
    return true;
  }

  private say(line: string): void {
    this.lines.push(line);
  }

  private finish(pass: boolean): void {
    this.pass = pass;
    this.done = true;
    this.running = false;
    this.say(pass ? "PASS: everything the probe checks worked." : "FAIL: see the lines above.");
  }

  private statePath(): string {
    return path.join(this.o.supportDir, PROBE_FILE);
  }

  private async channel(bridge: CliqBridge): Promise<{ unique: string; chatId: string } | null> {
    try {
      const saved = JSON.parse(fs.readFileSync(this.statePath(), "utf8")) as { target?: string };
      if (saved.target) return parseCliqTarget(saved.target);
    } catch {
      // not made yet
    }
    const made = await bridge.run("create-channel", {
      name: PROBE_CHANNEL_NAME,
      description: "Squeak's live check of its Cliq handlers. Safe to mute.",
    });
    if (!made.chatId || !made.uniqueName) return null;
    fs.writeFileSync(this.statePath(), JSON.stringify({ target: cliqTarget(made.uniqueName, made.chatId) }), {
      mode: 0o600,
    });
    this.say(
      `Made the "${PROBE_CHANNEL_NAME}" channel${made.botAdded === false ? " (the bot was NOT added: add it in Cliq)" : ""}.`,
    );
    return { unique: made.uniqueName, chatId: made.chatId };
  }

  private async run(): Promise<void> {
    const bridge = this.o.bridge();
    const email = this.o.ownerEmail();
    if (!bridge || !email) {
      this.say("Cliq is not set up on this Mac: finish the setup in Settings first.");
      return this.finish(false);
    }
    // 1. The contract.
    let incomingCurrent = false;
    for (const status of this.o.contract.view()) {
      const state = status.current
        ? "current"
        : status.heard === null
          ? "never heard"
          : `STALE (reports ${status.heard})`;
      this.say(`handler ${status.piece}: ${state}`);
      if (status.piece === "incoming") incomingCurrent = status.current;
    }
    if (!incomingCurrent) {
      this.say("The Incoming Webhook handler is not the current one: paste it again in Settings, then run this again.");
      return this.finish(false);
    }
    // 2. The channel.
    const channel = await this.channel(bridge);
    if (!channel) {
      this.say("Cliq did not make the probe channel.");
      return this.finish(false);
    }
    // 3. One batch of three posts, the middle one a card with a button.
    const began = this.now();
    const stamp = new Date(began).toISOString().slice(11, 19);
    const button = cliqButtonsPayload([
      { label: "Tap me", key: `${TAP_PREFIX}${this.token}`, function: { name: CLIQ_BUTTON_FUNCTION, owner: email } },
    ]);
    const common = { channel: channel.unique, chat: channel.chatId };
    const timing: BridgeTiming = {};
    const batch = await bridge.batch(
      [
        { op: "send", fields: { ...common, text: `Squeak probe ${stamp}: post 1 of 3` } },
        {
          op: "send",
          fields: {
            ...common,
            text: `Squeak probe ${stamp}: post 2 of 3. Tap the button.`,
            buttons: JSON.stringify(button),
          },
        },
        { op: "send", fields: { ...common, text: `Squeak probe ${stamp}: post 3 of 3` } },
      ],
      timing,
    );
    const ran = batch.items.filter((i) => i.ok).length;
    this.say(
      `batch of 3: webhook accepted it in ${timing.acceptedMs ?? "?"} ms, the result arrived in ${timing.resultMs ?? "?"} ms; ${ran} of 3 ran.`,
    );
    const failed = batch.items.find((i) => !i.ok);
    if (failed) this.say(`Cliq refused one: ${failed.error ?? "no reason given"}.`);
    const cardId = canonicalMessageId(batch.items[1]?.messageId);
    if (ran < 3 || !cardId) return this.finish(false);
    // 4. The history: is the button really on the card?
    const read = await bridge.run("history", {
      chat: channel.chatId,
      fromtime: String(began - 60_000),
      limit: "20",
    });
    const card = (read.history ?? []).find((m) => canonicalMessageId(m.id) === cardId);
    let buttonOk = false;
    if (!card) this.say("The card is not in the channel's history yet.");
    else if (card.hasButtons === true) {
      buttonOk = true;
      this.say("history: the card carries its button.");
    } else this.say("history: the card has NO button (Cliq dropped it, or does not report buttons in history).");
    // 5. The tap.
    this.say(
      `Waiting up to ${Math.round((this.o.tapWaitMs ?? TAP_WAIT_MS) / 1000)} s for you to tap "Tap me" in the "${PROBE_CHANNEL_NAME}" channel in Cliq...`,
    );
    const deadline = this.now() + (this.o.tapWaitMs ?? TAP_WAIT_MS);
    while (this.tapped === null && this.now() < deadline) await new Promise((r) => setTimeout(r, 250));
    if (this.tapped === null) this.say("No tap came back in time.");
    else this.say(`the tap came back ${Math.round((this.tapped - began) / 100) / 10} s after the batch started.`);
    // The tap is the proof the button is there; the history only says whether Cliq reports buttons back.
    if (this.tapped !== null && !buttonOk)
      this.say("(The tap worked, so the button is there; history just does not show it.)");
    this.finish(this.tapped !== null);
  }
}
