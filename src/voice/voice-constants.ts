// Owns the voice numbers shared by more than one file: PIN shape and tries, call and memo hold limits, audio rates.
// Must import nothing: the Home Assistant gateway bundle pulls this file in and may not reach fleet or Cliq code.

/** A PIN is 4 to 12 digits: what a keypad can enter before `#`. */
export const PIN_MIN_LENGTH = 4;
export const PIN_MAX_LENGTH = 12;
export const PIN_FORMAT = new RegExp(`^\\d{${PIN_MIN_LENGTH},${PIN_MAX_LENGTH}}$`);
/** Wrong PINs allowed in one call, on the gateway's dialog and on the Mac's inbound flow alike. */
export const PIN_TRIES = 2;

/** On a live call: how often the line asks the Mac how the work is going while the person holds. */
export const CALL_HOLD_POLL_MS = 10_000;
/** The most a live call holds for the Mac (11 minutes). Separate from the memo maximum on purpose. */
export const CALL_HOLD_MAX_MS = 11 * 60_000;
/** The most a memo call's hold lasts on the Mac side (10 minutes). Separate from the call maximum on purpose. */
export const MEMO_HOLD_MAX_MS = 10 * 60_000;

/** Phone line audio: 8 kHz mono (G.711 mu-law on the wire, 16-bit PCM in WAV files). */
export const LINE_RATE = 8_000;
/** Speech recognition input: 16 kHz mono 16-bit. */
export const STT_RATE = 16_000;
/** What the natural-voice model renders at before it is brought down to `LINE_RATE`. */
export const NATURAL_SOURCE_RATE = 24_000;
