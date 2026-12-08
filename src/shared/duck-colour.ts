// A thread's Duck colour, picked from its id alone. A byte-for-byte port of the Mac's `ThreadDuck.colour(for:)`
// (macos/Sources/SqueakMacCore/Model/ThreadDuck.swift) and its palette (`PondColours.all`, `PondTint.hsb`), so the
// daemon, the Mac and the iPhone agree. FNV-1a over the id's UTF-8 bytes (32-bit), modulo the 11 pond colours.
// `DUCK_VECTORS` is the Swift `ThreadDuck.vectors`, asserted in duck-colour.test.ts.

/** The Squeak GitHub Pages site; the per-colour duck PNGs sit beside apple-touch-icon.png. */
export const DUCK_IMAGE_BASE = "https://sibhimanyu.github.io/squeak/ducks";

/** The pond palette in Swift's order: a name and a hue in degrees. The order is part of the hash. */
export const DUCK_PALETTE = [
  { name: "red", hue: 355 },
  { name: "coral", hue: 10 },
  { name: "lime", hue: 95 },
  { name: "green", hue: 140 },
  { name: "teal", hue: 175 },
  { name: "cyan", hue: 195 },
  { name: "blue", hue: 220 },
  { name: "indigo", hue: 245 },
  { name: "violet", hue: 270 },
  { name: "purple", hue: 295 },
  { name: "pink", hue: 325 },
] as const;

export type DuckColourName = (typeof DUCK_PALETTE)[number]["name"];

export const DUCK_VECTORS: ReadonlyArray<readonly [string, DuckColourName]> = [
  ["a", "indigo"],
  ["session-1", "violet"],
  ["claude:4f2a9c1e-77b0-4d2a-9d11-0a5c3e9b8f10", "lime"],
  ["native-7c1d", "blue"],
  ["conductor-chat-42", "violet"],
];

/** Swift `PondTint.hsb`: hue in degrees, saturation and brightness 0..1, to RGB 0..1. */
export function hsb(hue: number, s: number, v: number): [number, number, number] {
  const h = (((hue % 360) + 360) % 360) / 60;
  const c = v * s;
  const x = c * (1 - Math.abs((h % 2) - 1));
  const m = v - c;
  const [r, g, b] =
    Math.trunc(h) === 0
      ? [c, x, 0]
      : Math.trunc(h) === 1
        ? [x, c, 0]
        : Math.trunc(h) === 2
          ? [0, c, x]
          : Math.trunc(h) === 3
            ? [0, x, c]
            : Math.trunc(h) === 4
              ? [x, 0, c]
              : [c, 0, x];
  return [r + m, g + m, b + m];
}

export function hexOf([r, g, b]: [number, number, number]): string {
  const byte = (n: number) =>
    Math.round(Math.min(1, Math.max(0, n)) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${byte(r)}${byte(g)}${byte(b)}`.toUpperCase();
}

/** Swift `ThreadDuck.rgb(for:dark:)`: the hue at 0.70/0.80 in light, 0.55/0.95 in dark. */
export function duckHex(colour: DuckColourName, dark = false): string {
  const hue = DUCK_PALETTE.find((c) => c.name === colour)!.hue;
  return hexOf(dark ? hsb(hue, 0.55, 0.95) : hsb(hue, 0.7, 0.8));
}

/** Swift `ThreadDuck.index(for:)`. */
export function duckIndexOf(seed: string): number {
  let h = 2166136261;
  for (const byte of new TextEncoder().encode(seed)) h = Math.imul(h ^ byte, 16777619) >>> 0;
  return h % DUCK_PALETTE.length;
}

export function duckColourOf(seed: string): DuckColourName {
  return DUCK_PALETTE[duckIndexOf(seed)]!.name;
}

/** The public PNG for a thread's duck, from the same id the Mac hashes. */
export function duckImageUrl(colourSeed: string): string {
  return `${DUCK_IMAGE_BASE}/duck-${duckColourOf(colourSeed)}.png`;
}
