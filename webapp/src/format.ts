// Small drawing helpers: a Pond's tint from its id (never in the duck's yellow band, DESIGN.md), and short ages. Relative
// time in words ("5 min ago") is src/shared/words.ts, never here.

const fnv = (text: string): number => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h;
};

/** A hue 0..359 that is never in 25..75 (the duck's band, which is only ever the accent). */
export function hueOf(key: string): number {
  const x = fnv(key) % 310;
  return x < 25 ? x : x + 50;
}

export const initial = (name: string): string => (name.trim().charAt(0) || "?").toUpperCase();

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const startOfDay = (t: number): number => {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

/** The short form for a row: "4 min", "1 h", "Yesterday", "Mon", "3 Dec". Calendar days and dates, so it stays here; "x ago" is Words. */
export function age(now: number, at: number): string {
  const mins = Math.max(0, Math.floor((now - at) / 60_000));
  if (mins < 1) return "now";
  if (mins < 60) return `${mins} min`;
  const days = Math.round((startOfDay(now) - startOfDay(at)) / 86_400_000);
  if (days < 1) return `${Math.floor(mins / 60)} h`;
  if (days === 1) return "Yesterday";
  if (days < 7) return DAYS[new Date(at).getDay()]!;
  return new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}
