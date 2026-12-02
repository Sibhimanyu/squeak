import fs from "node:fs";
import path from "node:path";

import { logger } from "../utils/logger.js";
import type { CallDialog, DialogAction } from "./dialog.js";
import type { CallQuality } from "./line-quality.js";
import { configFile, delay, dtmfDigit, isSafeAccountValue, SipLine, type LineConfig } from "./sip-line.js";
import type { Speaker } from "./tts.js";

// The baresip plumbing lives in sip-line.ts; these are re-exported for the files that have always imported them here.
export {
  accountsFile,
  configFile,
  encodeNetstring,
  isSafeAccountValue,
  NetstringReader,
  parseEvent,
  type LineConfig,
} from "./sip-line.js";

/**
 * Squeak's phone line: a SIP extension on your PBX (3CX's free edition is enough), run by `baresip`
 * as a child process and driven over its `ctrl_tcp` module. A process per call keeps the line clean:
 * nothing stays registered, listening or holding a socket between calls, and a stuck call dies with
 * its process.
 *
 * Audio never touches the Mac's speakers or microphone: `aufile` plays a WAV into the call and writes
 * what the other side says to a WAV (for dictation later).
 */

export type CallResult =
  | { status: "answered"; letter: string | null; quality?: CallQuality }
  | { status: "unanswered" }
  | { status: "failed"; reason: string };

const REGISTER_TIMEOUT_MS = 12_000;
/** Ringing this long without a pickup ends the call. */
const RING_TIMEOUT_MS = 40_000;
/** After a prompt ends, how long to wait for a key. */
const KEY_TIMEOUT_MS = 25_000;
/** Hard ceiling on one call, baresip's own `-t` included. */
const MAX_CALL_MS = 4 * 60_000;
const GOODBYE_PAD_MS = 400;

export class BaresipLine {
  constructor(
    private readonly config: LineConfig,
    private readonly speaker: Speaker,
  ) {}

  /** Rings `callee` and runs the dialog on the keypad until it ends. Never throws. */
  async call(callee: string, dialog: CallDialog): Promise<CallResult> {
    if (!isSafeAccountValue(callee) || !/^[\w.+*#-]+$/.test(callee)) {
      return { status: "failed", reason: "The number to call is not one Squeak will dial." };
    }
    const runDir = path.join(this.config.dir, `call-${Date.now()}`);
    let sip: SipLine | null = null;
    try {
      const first = dialog.start().find((a): a is Extract<DialogAction, { type: "play" }> => a.type === "play");
      const prompt = first ? await this.speaker.speak(first.text) : null;
      if (!prompt) return { status: "failed", reason: "There was nothing to say." };

      sip = new SipLine({
        line: this.config,
        runDir,
        configText: (port) => configFile(this.config, port, prompt.file, path.join(runDir, "heard.wav")),
        extraArgs: ["-t", String(Math.ceil(MAX_CALL_MS / 1000))],
        tailChars: 2000,
      });
      await sip.start();
      return await this.drive(sip, callee, dialog, prompt.durationMs);
    } catch (error) {
      return { status: "failed", reason: error instanceof Error ? error.message : String(error) };
    } finally {
      sip?.terminate();
      fs.rmSync(runDir, { recursive: true, force: true });
    }
  }

  private drive(sip: SipLine, callee: string, dialog: CallDialog, firstMs: number): Promise<CallResult> {
    return new Promise<CallResult>((resolve) => {
      let registered = false;
      let established = false;
      let letter: string | null = null;
      let hangingUp = false;
      let keyTimer: NodeJS.Timeout | null = null;
      let chain: Promise<void> = Promise.resolve();

      const send = (command: string, params?: string): void => sip.send(command, params);
      const done = (result: CallResult): void => {
        if (keyTimer) clearTimeout(keyTimer);
        clearTimeout(registerTimer);
        clearTimeout(ringTimer);
        clearTimeout(hardTimer);
        sip.closeSocket();
        resolve(result);
      };
      const armKeyTimer = (afterMs: number): void => {
        if (keyTimer) clearTimeout(keyTimer);
        keyTimer = setTimeout(() => send("hangup"), afterMs + KEY_TIMEOUT_MS);
      };
      const registerTimer = setTimeout(
        () =>
          done({
            status: "failed",
            reason: `The PBX did not accept Squeak's extension in time. ${sip.lastOutput()}`.trim(),
          }),
        REGISTER_TIMEOUT_MS,
      );
      let ringTimer: NodeJS.Timeout = setTimeout(() => undefined, 0);
      const hardTimer = setTimeout(
        () => done(established ? { status: "answered", letter } : { status: "unanswered" }),
        MAX_CALL_MS,
      );

      const play = async (text: string): Promise<number> => {
        const speech = await this.speaker.speak(text);
        send("ausrc", `aufile,${speech.file}`);
        return speech.durationMs;
      };
      const perform = async (action: DialogAction): Promise<void> => {
        if (action.type === "answer") {
          letter = action.letter;
          return;
        }
        if (action.type === "play") {
          armKeyTimer(await play(action.text));
          return;
        }
        // Follow-ups (a message, a status) are the gateway's; this direct line never offers them.
        if (action.type === "follow" || action.type === "converse") return;
        hangingUp = true;
        if (action.text) await delay((await play(action.text)) + GOODBYE_PAD_MS);
        send("hangup");
      };

      sip.listen({
        onEvent: (event) => {
          const digit = dtmfDigit(event);
          switch (event.type) {
            case "REGISTER_OK":
              if (!registered) {
                registered = true;
                clearTimeout(registerTimer);
                ringTimer = setTimeout(() => send("hangup"), RING_TIMEOUT_MS);
                sip.dial(callee);
              }
              break;
            case "REGISTER_FAIL":
              done({
                status: "failed",
                reason: `The PBX refused Squeak's extension (${event.param || "no reason"}). Check the extension, authentication ID and password.`,
              });
              break;
            case "CALL_ESTABLISHED":
              established = true;
              clearTimeout(ringTimer);
              armKeyTimer(firstMs);
              break;
            case "CALL_DTMF_START":
              if (established && !hangingUp && digit !== null) {
                chain = chain
                  .then(async () => {
                    for (const action of dialog.key(digit)) await perform(action);
                  })
                  .catch((error: unknown) => {
                    logger.warn("voice dialog step failed", {
                      error: error instanceof Error ? error.message : String(error),
                    });
                  });
              }
              break;
            case "CALL_CLOSED":
              done(established ? { status: "answered", letter } : { status: "unanswered" });
              break;
            default:
              break;
          }
        },
        onSocketError: () => done({ status: "failed", reason: "Lost baresip's control connection." }),
      });
      void sip.exited.then(() =>
        done(
          established
            ? { status: "answered", letter }
            : {
                status: "failed",
                reason: `baresip stopped. ${sip.lastOutput()}`.trim(),
              },
        ),
      );
    });
  }
}
