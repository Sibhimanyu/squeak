// What the page keeps between a sign-in and the next visit: the account token the hosted-login handoff returns, in
// sessionStorage (this tab only; no cookie, nothing that crosses a domain). The same handoff the existing web app uses.

import type { AppConfig } from "./config.js";

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}
export type Provider = "zoho" | "email";

const TOKEN_KEY = "squeak-cli-web-token";
const NOTE_KEY = "squeak-cli-web-note";
// The relay's handoff puts the token in the fragment: `#squeak-token=at.<...>&exp=<epoch ms>`.
const TOKEN_FRAGMENT =
  /^#squeak-token=(at\.[A-Za-z0-9_-]{1,64}\.\d{1,15}\.[A-Za-z0-9_-]{1,400}\.[A-Za-z0-9_-]{16,100})&exp=(\d{1,15})$/;
const NOTE_FRAGMENT = /^#squeak-signin=(busy|failed)$/;

/** Keeps the token a handoff left in the address. True when the address carried one (the caller then clears it). */
export function takeHandoffToken(hash: string, storage: KeyValueStore): boolean {
  const m = TOKEN_FRAGMENT.exec(hash);
  if (!m) return false;
  try {
    storage.setItem(TOKEN_KEY, JSON.stringify({ token: m[1], exp: Number(m[2]) }));
  } catch {
    // storage refused: the person signs in again next visit
  }
  return true;
}

/** Keeps `#squeak-signin=busy|failed` (a handoff that could not finish) for the sign-in screen. True when there was one. */
export function takeSigninNote(hash: string, storage: KeyValueStore): boolean {
  const m = NOTE_FRAGMENT.exec(hash);
  if (!m) return false;
  try {
    storage.setItem(NOTE_KEY, m[1]!);
  } catch {
    // the screen simply shows the buttons
  }
  return true;
}

/** The kept note, once. */
export function readSigninNote(storage: KeyValueStore): string | null {
  try {
    const v = storage.getItem(NOTE_KEY);
    storage.removeItem(NOTE_KEY);
    return v === "busy"
      ? "Squeak is busy, try again in a moment."
      : v === "failed"
        ? "Sign-in didn't finish. Try again."
        : null;
  } catch {
    return null;
  }
}

export function readToken(storage: KeyValueStore, now = Date.now()): string | null {
  try {
    const t = JSON.parse(storage.getItem(TOKEN_KEY) ?? "null") as { token?: unknown; exp?: unknown } | null;
    if (t && typeof t.token === "string" && typeof t.exp === "number" && t.exp > now) return t.token;
  } catch {
    // unreadable: none
  }
  return null;
}

export function clearToken(storage: KeyValueStore): void {
  try {
    storage.removeItem(TOKEN_KEY);
  } catch {
    // nothing kept
  }
}

/** Hosted login on the relay's origin, back to this app's home with the token in the fragment. */
export function handoffUrl(config: AppConfig, provider: Provider): string {
  const params = new URLSearchParams({ return: `${config.appOrigin}/`, provider });
  return `${config.signInBase}/account/handoff?${params}`;
}

/** Ends the hosted-login session on the relay's origin (the token alone is not the session), then returns to this app's sign-in. */
export function logoutUrl(config: AppConfig): string {
  return `${config.signInBase}/account/logout?${new URLSearchParams({ return: `${config.appOrigin}/` })}`;
}
