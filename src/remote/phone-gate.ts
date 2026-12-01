// Owns the one gate every phone message passes (docs/remote-channel.md checks 1-2: device signature, decryption, expiry,
// nonce) and the add-on size cap. Must not know any kind: what a kind does with a passed message is its handler's job.
import type { ChannelDoc } from "../cloud/store.js";
import { ADDON_COMMAND_MAX_CHARS } from "./command-kinds.js";
import type { NonceLedger } from "./nonce-ledger.js";
import { NONCE_WINDOW_MS } from "./nonce-ledger.js";
import type { PairedDevice, RemoteActivity, RemoteCommand, RemoteConfig } from "./remote-bridge.js";
import { open, verifyDeviceSignature } from "./remote-crypto.js";

export type PhoneVerdict = { write: boolean; result: Record<string, unknown> };

export type PhoneGateOutcome =
  | { pass: true; device: PairedDevice; command: RemoteCommand; now: number }
  | { pass: false; verdict: PhoneVerdict };

export interface PhoneGateInput {
  config: RemoteConfig;
  id: string;
  doc: ChannelDoc;
  now: () => number;
  ledger: NonceLedger;
  log: (device: string, outcome: RemoteActivity["outcome"], detail: string) => void;
}

/**
 * Signature, then decryption, then freshness, then the nonce; the first failure wins. A bad signature or an unopenable
 * box gets no result at all (an unsigned writer learns nothing); an expired or replayed command is refused in words.
 * The nonce is spent here, before any kind runs, so a kind that refuses still cannot be replayed.
 */
export function gatePhoneCommand(input: PhoneGateInput): PhoneGateOutcome {
  const { config, id, doc, ledger, log } = input;
  const device = config.devices.find((candidate) => candidate.id === doc.device);
  // 1. A paired, unrevoked device signed exactly this box.
  if (!device || device.revokedAt || !doc.sig || !verifyDeviceSignature(device.publicKey, doc.box, doc.sig)) {
    log(device?.name ?? "unknown device", "rejected", "signature did not verify");
    return { pass: false, verdict: { write: false, result: {} } };
  }

  let command: RemoteCommand;
  try {
    command = open<RemoteCommand>(config.key, doc.box);
  } catch {
    log(device.name, "rejected", "could not be decrypted");
    return { pass: false, verdict: { write: false, result: {} } };
  }

  const refuse = (reason: string): PhoneGateOutcome => {
    log(device.name, "rejected", reason);
    return { pass: false, verdict: { write: true, result: { id, status: "refused", reason } } };
  };

  // 2. Fresh, and never seen before.
  const now = input.now();
  ledger.prune(now);
  if (typeof command.expiresAt !== "number" || command.expiresAt < now || command.expiresAt > now + NONCE_WINDOW_MS) {
    return refuse("That reply expired before this Mac saw it. Send it again.");
  }
  if (typeof command.nonce !== "string" || command.nonce.length < 16 || ledger.has(command.nonce)) {
    return refuse("That reply was already received.");
  }
  ledger.add(command.nonce, command.expiresAt);
  return { pass: true, device, command, now };
}

/** An add-on's handler is given no more than this many serialized characters; core's own kinds read exact keys. */
export function withinAddonSize(command: Record<string, unknown>): boolean {
  return JSON.stringify(command).length <= ADDON_COMMAND_MAX_CHARS;
}
