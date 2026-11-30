// The sealing LAYOUT every sealer shares: lengths, the Pond HKDF info and the signed text. Node-free (the web bundles it)
// and constants only: it must never import node:crypto or WebCrypto, and never change a value (every byte is on the wire).

/** AES-256-GCM nonce, in the phone channel's box, a Pond document box and a member box alike. */
export const NONCE_BYTES = 12;
/** AES-GCM authentication tag, appended after the ciphertext. */
export const TAG_BYTES = 16;
/** A P-256 public key as x963 (0x04 || X || Y). */
export const X963_BYTES = 65;
/** HKDF-SHA256 info for a box sealed to a Pond member (the phone channel has no HKDF: it uses the raw channel key). */
export const POND_WRAP_INFO = "squeak-pond-key-v1";

/** What a Pond signature covers: the document's path and its box, so neither can be swapped. */
export const signedText = (docPath: string, box: string): string => `${docPath}\n${box}`;
