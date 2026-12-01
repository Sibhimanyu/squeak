// Media and add-on kinds: `media`, `voiceSample`, and a kind an enabled add-on owns.
// Bodies are the bridge's own methods moved verbatim (`this` is the bridge, typed as `PhoneHost`); a kind's guards
// and refusal sentences are unchanged. Must not be called except through the registry in remote-bridge.ts.
import { isEngineId } from "../../voice/voice-engines.js";
import crypto from "node:crypto";
import fs from "node:fs";
import { logger } from "../../utils/logger.js";
import type { AddonCommandHandler, AddonPhoneCall, PhoneMediaResult } from "../../addons.js";
import { withinAddonSize } from "../phone-gate.js";
import { seal } from "../remote-crypto.js";
import {
  type RemoteConfig,
  type PairedDevice,
  type MediaCommand,
  MEDIA_CHUNK_BYTES,
  MEDIA_CHUNK_TIMEOUT_MS,
  MEDIA_TTL_MS,
  VOICE_SAMPLE_GAP_MS,
} from "../remote-bridge.js";
import type { PhoneHost } from "./host.js";

/**
 * A film or soundtrack on a workflow's card: only what the card waiting now
 * plays, read inside its project, sent as a phone copy in sealed chunks.
 * Only on the Realtime Database: Firestore's rules have no `media`, and its
 * per-document billing is wrong for megabytes.
 */
export async function handleMedia(
  this: PhoneHost,
  config: RemoteConfig,
  device: PairedDevice,
  id: string,
  command: MediaCommand,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const refuse = (reason: string) => {
    this.log(device.name, "rejected", `media: ${reason}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  if (
    command.v !== 1 ||
    typeof command.source !== "string" ||
    !command.source.trim() ||
    command.source.length > 2_000
  ) {
    return refuse("Not a request this Mac understands.");
  }
  if (!this.deps.store.watch) {
    return refuse("This Mac can't send films to a phone.");
  }
  // Which folder a film or soundtrack may be read from is the owning add-on's call; the upload below is core's.
  const claimed = this.deps.addonPhone?.media(
    command as unknown as Record<string, unknown>,
    addonCall.call(this, device, this.now()),
  );
  if (!claimed) {
    return refuse("This Mac can't send films to a phone.");
  }
  if ("refuse" in claimed) {
    return refuse(claimed.refuse);
  }
  const prepare = claimed.prepare;
  const projectDir = claimed.projectDir;
  if (this.mediaBusy.has(device.id)) {
    return refuse("Your Mac is still sending the last one.");
  }
  this.mediaBusy.add(device.id);
  try {
    let prepared: PhoneMediaResult;
    try {
      prepared = await prepare(command.source, projectDir);
    } catch {
      prepared = { ok: false, reason: "Your Mac couldn't read that." };
    }
    if (!prepared.ok) {
      return refuse(prepared.reason);
    }
    const file = prepared.file;
    const cacheKey = `${file.path}|${file.bytes}`;
    const held = this.mediaUploads.get(cacheKey);
    const now = this.now();
    if (held && held.expiresAt - now > 5 * 60_000) {
      return { write: true, result: { id, status: "sent", media: held.media } };
    }
    const bytes = await fs.promises.readFile(file.path);
    const media = await uploadMedia.call(this, config, bytes, file.mime, now);
    this.mediaUploads.set(cacheKey, { media, expiresAt: now + MEDIA_TTL_MS });
    this.log(
      device.name,
      "sent",
      `${file.mime.startsWith("video") ? "a film" : "a soundtrack"} (${Math.round(bytes.length / 1024)} KB)`,
    );
    return { write: true, result: { id, status: "sent", media } };
  } catch (error) {
    logger.warn("remote media upload failed", { error: error instanceof Error ? error.message : String(error) });
    return refuse("Your Mac couldn't send that. Try again.");
  } finally {
    this.mediaBusy.delete(device.id);
  }
}

/**
 * Seals `bytes` into `media/<id>-<i>` chunks (two writes at a time) and answers the reference a phone fetches them
 * by. Every chunk is on the ledger before its write, so a restart mid-upload still deletes it.
 */
export async function uploadMedia(
  this: PhoneHost,
  config: RemoteConfig,
  bytes: Buffer,
  mime: string,
  now: number,
): Promise<{ id: string; chunks: number; bytes: number; sha256: string; mime: string }> {
  const mediaId = crypto.randomBytes(12).toString("hex");
  const chunks = Math.max(1, Math.ceil(bytes.length / MEDIA_CHUNK_BYTES));
  const docs = Array.from({ length: chunks }, (_, index) => this.channel(config, "media", `${mediaId}-${index}`));
  this.rememberMedia(docs, now + MEDIA_TTL_MS);
  const upload = async (index: number) => {
    const data = bytes.subarray(index * MEDIA_CHUNK_BYTES, (index + 1) * MEDIA_CHUNK_BYTES).toString("base64");
    await this.deps.store.set(
      docs[index]!,
      { box: seal(config.key, { i: index, n: chunks, data }), at: now },
      { timeoutMs: MEDIA_CHUNK_TIMEOUT_MS },
    );
  };
  // Two at a time: on a thin uplink more in parallel only splits the same bandwidth and
  // pushes each write toward its timeout.
  for (let start = 0; start < chunks; start += 2) {
    await Promise.all(Array.from({ length: Math.min(2, chunks - start) }, (_, offset) => upload(start + offset)));
  }
  return {
    id: mediaId,
    chunks,
    bytes: bytes.length,
    sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
    mime,
  };
}

/**
 * "Play voice sample" from a phone: `{ v: 1, kind: "voiceSample", voice, engine?, nonce, expiresAt }`, exactly these keys.
 * The Mac makes the sample through the Mac app's own preview function and leaves it as one sealed `media` chunk
 * set (Realtime Database only), answered as `media` like a film's. It touches no chat and carries no words, so
 * no Face ID. One at a time, and one per 5 s per device.
 */
export async function handleVoiceSample(
  this: PhoneHost,
  config: RemoteConfig,
  device: PairedDevice,
  id: string,
  command: Record<string, unknown>,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const refuse = (reason: string, log = reason) => {
    this.log(device.name, "rejected", `voice sample: ${log}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  const voice = this.deps.voice;
  if (!voice?.preview || !this.deps.store.watch || command.v !== 1) {
    return refuse("This Mac can't send a voice sample to a phone.", "not available");
  }
  // `engine` is optional (an older phone sends none): the sample is of that engine, else of the current one.
  const keys = Object.keys(command).sort().join(",");
  if (keys !== "expiresAt,kind,nonce,v,voice" && keys !== "engine,expiresAt,kind,nonce,v,voice") {
    return refuse("Not a voice sample this Mac understands.", "bad keys");
  }
  const name = command.voice;
  const state = voice.state() as {
    natural?: {
      installed?: unknown;
      voices?: unknown;
      engine?: unknown;
      engines?: Array<{ id?: unknown; installed?: unknown; voices?: unknown }>;
    };
  } | null;
  if (command.engine !== undefined && !isEngineId(command.engine)) {
    return refuse("Not a voice engine this Mac offers.", "unknown engine");
  }
  // The engine's own entry decides the voices and whether it is installed; a Mac without `engines` is Kokoro-only.
  const entry =
    command.engine === undefined || command.engine === state?.natural?.engine
      ? undefined
      : state?.natural?.engines?.find((candidate) => candidate?.id === command.engine);
  if (command.engine !== undefined && command.engine !== state?.natural?.engine && !entry) {
    return refuse("Not a voice engine this Mac offers.", "unknown engine");
  }
  const offered = entry ?? state?.natural;
  const voices = Array.isArray(offered?.voices) ? (offered!.voices as { id?: unknown }[]) : [];
  if (typeof name !== "string" || !/^[A-Za-z0-9_]{1,40}$/.test(name) || !voices.some((item) => item?.id === name)) {
    return refuse("Not a voice this Mac offers.", "unknown voice");
  }
  if (offered?.installed !== true) {
    return refuse("The realistic voice isn't installed on this Mac.", "not installed");
  }
  const now = this.now();
  if (this.sampleBusy.has(device.id)) return refuse("Your Mac is still making the last sample.", "busy");
  if (now - (this.sampleAt.get(device.id) ?? 0) < VOICE_SAMPLE_GAP_MS) {
    return refuse("Wait a few seconds before playing another sample.", "rate limited");
  }
  this.sampleBusy.add(device.id);
  this.sampleAt.set(device.id, now);
  try {
    let wav: Buffer | null = null;
    try {
      wav =
        command.engine === undefined ? await voice.preview(name) : await voice.preview(name, command.engine as string);
    } catch {
      wav = null;
    }
    if (!wav || wav.length === 0) {
      return refuse(
        "Your Mac couldn't make the sample. Check that the voice is installed, then try again.",
        "no sample",
      );
    }
    const media = await uploadMedia.call(this, config, wav, "audio/wav", now);
    this.log(device.name, "sent", `a voice sample (${Math.round(wav.length / 1024)} KB)`);
    return { write: true, result: { id, status: "sent", media } };
  } catch (error) {
    logger.warn("remote voice sample upload failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return refuse("Your Mac couldn't send the sample. Try again.", "upload failed");
  } finally {
    this.sampleBusy.delete(device.id);
  }
}

export function addonCall(this: PhoneHost, device: PairedDevice, now: number): AddonPhoneCall {
  return { deviceName: device.name, now, snapshot: this.deps.snapshot() };
}

/**
 * A phone command of a kind an add-on owns. Signature, decryption, expiry and the nonce have already held, and no
 * add-on can register a kind core handles. Core caps the box here, refuses while the add-on is off, hands the
 * handler the command and the Mac's own snapshot (never the document, the key or the store), and writes the sealed
 * result and the log line itself.
 */
export async function handleAddonCommand(
  this: PhoneHost,
  device: PairedDevice,
  id: string,
  kind: unknown,
  command: Record<string, unknown>,
  now: number,
): Promise<{ write: boolean; result: Record<string, unknown> }> {
  const refuse = (reason: string) => {
    this.log(device.name, "rejected", `${typeof kind === "string" ? kind : "command"}: ${reason}`);
    return { write: true, result: { id, status: "refused", reason } };
  };
  const found = typeof kind === "string" ? (this.deps.addonPhone?.command(kind) ?? null) : null;
  if (!found) {
    return refuse("Not a request this Mac understands.");
  }
  if ("disabled" in found) {
    return refuse("This Mac can't answer that from a phone.");
  }
  if (!withinAddonSize(command)) {
    return refuse("Not a request this Mac understands.");
  }
  let result: Awaited<ReturnType<AddonCommandHandler>>;
  try {
    result = await found.handler(command, addonCall.call(this, device, now));
  } catch (error) {
    logger.warn("add-on command failed", {
      kind: String(kind),
      error: error instanceof Error ? error.message : String(error),
    });
    return refuse("Your Mac couldn't do that. Try again.");
  }
  if (!result.ok) {
    return refuse(result.reason);
  }
  this.log(device.name, "sent", result.log ?? result.said);
  this.nudgePublish(500);
  return { write: true, result: { id, status: "sent", said: result.said } };
}
