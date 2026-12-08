// The ONE redaction rule for what is logged (src/utils/logger.ts): token shapes, secret-bearing `.env` keys and headers,
// and the exact values this process knows are secret (`registerSecret`). Pure; no imports from the rest of src/.
// docs/agents/cliq-secrets.md lists what is registered and why.

const known = new Set<string>();
/** Shorter than this is not worth matching literally: it would redact ordinary words. */
const MIN_SECRET_LENGTH = 8;

/** Remember a value that must never be logged: the relay secret, the Cliq key, the webhook URL, the owner's id. */
export function registerSecret(value: string | null | undefined): void {
  const text = value?.trim();
  if (text && text.length >= MIN_SECRET_LENGTH) known.add(text);
}

/** Test seam: forget everything registered. */
export function forgetSecrets(): void {
  known.clear();
}

/** The `.env` keys that carry Cliq secrets or identities. The daemon reads them once into its config, then drops them from `process.env`. */
export const CLIQ_SECRET_ENV_KEYS = [
  "SQUEAK_CLIQ_RELAY_SECRET",
  "SQUEAK_CLIQ_KEY",
  "SQUEAK_CLIQ_WEBHOOK_URL",
  "SQUEAK_CLIQ_OWNER_ID",
  "SQUEAK_CLIQ_OWNER_EMAIL",
  "SQUEAK_CLIQ_RELAY_ID",
] as const;

const SECRET_ENV_KEYS = [...CLIQ_SECRET_ENV_KEYS, "SQUEAK_REMOTE_API_KEY"].join("|");

export function redactLogString(value: string): string {
  let out = value
    .replace(/\b\d{6,}:[A-Za-z0-9_-]{20,}\b/g, "[REDACTED_TELEGRAM_BOT_TOKEN]")
    .replace(/(TELEGRAM_BOT_TOKEN=)\S+/g, "$1[REDACTED]")
    .replace(new RegExp(`\\b(${SECRET_ENV_KEYS})(\\s*[=:]\\s*)\\S+`, "g"), "$1$2[REDACTED]")
    .replace(/(zapikey=)[^&\s"']+/gi, "$1[REDACTED]")
    // Header values, plain or inside the handlers' Deluge map: x-squeak-cliq, x-squeak-mac-key, x-squeak-sig.
    .replace(/(x-squeak-(?:cliq|mac-key|sig|key)["']?\s*[:=]\s*["']?)[^"'\s,}]+/gi, "$1[REDACTED]")
    .replace(/([?&](?:auth|access_token|token|ticket|nonce|csrf)=)[^&\s"']+/gi, "$1[REDACTED]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [REDACTED]")
    .replace(/\b100\d\.[0-9a-f]{16,}\.[0-9a-f]{16,}\b/g, "[REDACTED_ZOHO_TOKEN]")
    .replace(/\/Users\/[^/\s]+/g, "/Users/[REDACTED]");
  for (const secret of known) out = out.split(secret).join("[REDACTED]");
  return out;
}
