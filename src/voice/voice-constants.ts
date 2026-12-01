// Owns the voice numbers shared by more than one file: PIN shape and tries, the memo activity window, audio rates.
// Must import nothing: the Home Assistant gateway bundle pulls this file in and may not reach fleet or Cliq code.

/** A PIN is 4 to 12 digits: what a keypad can enter before `#`. */
export const PIN_MIN_LENGTH = 4;
export const PIN_MAX_LENGTH = 12;
export const PIN_FORMAT = new RegExp(`^\\d{${PIN_MIN_LENGTH},${PIN_MAX_LENGTH}}$`);
/** Wrong PINs allowed in one call, on the gateway's dialog and on the Mac's inbound flow alike. */
export const PIN_TRIES = 2;

/** The chats read out in one menu without workspaces: a keypad's digits, and a menu a person can hold in mind. */
export const MENU_CHOICES = 6;

/** How long the Mac keeps a call's activity window open across a silent gap (10 minutes). */
export const MEMO_HOLD_MAX_MS = 10 * 60_000;

/** Phone line audio: 8 kHz mono (G.711 mu-law on the wire, 16-bit PCM in WAV files). */
export const LINE_RATE = 8_000;
/** Speech recognition input: 16 kHz mono 16-bit. */
export const STT_RATE = 16_000;
/** What the natural-voice model renders at before it is brought down to `LINE_RATE`. */
export const NATURAL_SOURCE_RATE = 24_000;
