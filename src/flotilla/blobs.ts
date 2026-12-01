import crypto from "node:crypto";

import { NONCE_BYTES, TAG_BYTES } from "../shared/box-layout.js";
import { readBlobRefs, type BlobRef } from "../shared/room-documents.js";
import { entropyBytes } from "./crypto.js";

export { readBlobRefs, type BlobRef };

/**
 * Pictures and files of a Room post, as the cloud keeps them (docs/cloud-layer.md, "Pictures and files"; issue #123). The
 * bytes are sealed here, on the device, under the Pond key and uploaded to the relay's Stratus bucket; the post names each by
 * id. The layout of a sealed blob is `<key version>.` then nonce (12), AES-256-GCM ciphertext and tag (16): the same box as a
 * document, as raw bytes, with the blob's own path as the additional authenticated data so the cloud cannot hand one blob
 * out as another.
 */

/** The blob's path, bound into its seal. */
export const blobAad = (pondId: string, blobId: string): string => `blobs/${pondId}/${blobId}`;

export const newBlobId = (): string => entropyBytes(16).toString("base64url");

export function sealBlob(
  keyBase64: string,
  version: string | number,
  pondId: string,
  blobId: string,
  bytes: Buffer,
): Buffer {
  const nonce = entropyBytes(NONCE_BYTES);
  const cipher = crypto.createCipheriv("aes-256-gcm", Buffer.from(keyBase64, "base64"), nonce);
  cipher.setAAD(Buffer.from(blobAad(pondId, blobId), "utf8"));
  const body = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return Buffer.concat([Buffer.from(`${version}.`, "ascii"), nonce, body, cipher.getAuthTag()]);
}

/** The key version a sealed blob names, or null when it has no head. */
export function blobVersion(sealed: Buffer): string | null {
  const dot = sealed.subarray(0, 10).indexOf(0x2e);
  return dot < 1 ? null : sealed.subarray(0, dot).toString("ascii");
}

/** Throws when the blob was altered, moved to another id or sealed with another key. */
export function openBlob(keys: Record<string, string>, pondId: string, blobId: string, sealed: Buffer): Buffer {
  const version = blobVersion(sealed);
  const key = version === null ? undefined : keys[version];
  if (version === null || !key) throw new Error("sealed with a key this Mac does not have");
  const raw = sealed.subarray(version.length + 1);
  if (raw.length < NONCE_BYTES + TAG_BYTES) throw new Error("blob too short");
  const decipher = crypto.createDecipheriv("aes-256-gcm", Buffer.from(key, "base64"), raw.subarray(0, NONCE_BYTES));
  decipher.setAAD(Buffer.from(blobAad(pondId, blobId), "utf8"));
  decipher.setAuthTag(raw.subarray(raw.length - TAG_BYTES));
  return Buffer.concat([decipher.update(raw.subarray(NONCE_BYTES, raw.length - TAG_BYTES)), decipher.final()]);
}

/** The wire form a surface draws, the same as an attachment of the Owner's own Room, with the cloud fetch as its address. */
export function blobView(pondId: string, ref: BlobRef): BlobRef & { url: string } {
  return { ...ref, url: `/native/ponds/${pondId}/room/blobs/${ref.id}` };
}
