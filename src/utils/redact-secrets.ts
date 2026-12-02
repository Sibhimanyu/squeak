// Owns the one "does this text look like a secret" rule. Pure: shared by what is read aloud (voice) and what is saved to
// Memory (native), which Members can read. Must not import from voice/ or native/.

/** Things that look like a secret, never to be read aloud. */
export function redactSecrets(text: string): string {
  return text
    .replace(/\b(?:sk|pk|ghp|gho|ghs|xox[abp]|AKIA|AIza)[-_A-Za-z0-9]{12,}/g, "a secret")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, "a secret")
    .replace(/\b(?:token|secret|password|passwd|api[_ -]?key)\s*[:=]\s*\S+/gi, "a secret")
    .replace(/\b[A-Fa-f0-9]{32,}\b/g, "a long code")
    .replace(/\b[A-Za-z0-9+/_-]{40,}={0,2}/g, "a long code");
}
