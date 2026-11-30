/**
 * Which chat is in front on the Mac (01.5b). The Mac sends it when the front chat changes and re-sends every ~25 s while
 * the app is active; `null` means none (another app is in front, or no chat is open). A focus nobody refreshed for
 * `FOCUS_TTL_MS` is gone, so a Mac that crashed or slept never leaves a chat silenced.
 */
export const FOCUS_TTL_MS = 60_000;

export class ChatFocus {
  private id: string | null = null;
  private at = 0;

  constructor(private readonly now: () => number = Date.now) {}

  set(sessionId: string | null): void {
    this.id = sessionId;
    this.at = this.now();
  }

  /** The chat in front, or null when none or the last word is older than the TTL. */
  current(): string | null {
    return this.id !== null && this.now() - this.at <= FOCUS_TTL_MS ? this.id : null;
  }
}
