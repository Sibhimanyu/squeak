// The state marks (DESIGN.md "State marks"): the pixel tide only while working, a triangle for waiting, nothing for idle.
import { DUCK_PATHS, DUCK_VIEWBOX } from "./duck-paths.js";
import type { Mark } from "./model.js";

export function Triangle() {
  return (
    <svg class="waiting" viewBox="0 0 24 24" width="20" height="20" role="img" aria-label="Waiting for a person">
      <path
        d="M12 3.5 2.8 19.5h18.4L12 3.5Z M12 10v4.5 M12 17.2v.1"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  );
}

/** A small cloud of square pixels, twinkling in CSS only; under reduced motion CSS swaps it for a still ring. */
const DOTS: [number, number][] = [
  [3, 0],
  [1, 1],
  [2, 1],
  [3, 1],
  [4, 1],
  [2, 2],
];
export function Tide() {
  return (
    <span class="tide" role="img" aria-label="Working">
      <svg viewBox="0 0 23 11" width="23" height="11" fill="currentColor" aria-hidden="true">
        {DOTS.map(([x, y], i) => (
          <rect key={i} x={x * 4} y={y * 4} width="3" height="3" style={{ animationDelay: `${i * 0.23}s` }} />
        ))}
      </svg>
      <svg
        class="still"
        viewBox="0 0 24 24"
        width="14"
        height="14"
        fill="none"
        stroke="currentColor"
        stroke-width="2.4"
        aria-hidden="true"
      >
        <path d="M12 3a9 9 0 1 0 9 9" stroke-linecap="round" />
      </svg>
    </span>
  );
}

export function StateMark({ mark }: { mark: Mark }) {
  return mark === "tide" ? <Tide /> : mark === "triangle" ? <Triangle /> : null;
}

/** The crew's colours: one per person, outside the duck's yellow band. Chosen by user id, so a person keeps theirs everywhere. */
const CREW: { c: string; soft: string }[] = [
  { c: "#C8366B", soft: "#FBE6EE" },
  { c: "#13877B", soft: "#DDF1EE" },
  { c: "#6B5BD6", soft: "#E8E5FA" },
  { c: "#2A6FB8", soft: "#DFEAF7" },
  { c: "#C8532B", soft: "#FBE7DE" },
  { c: "#3F8F3F", soft: "#E1F1DE" },
];
const hash = (key: string): number => {
  let h = 0;
  for (const c of key) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
};
/** The colours the relay assigned in this Pond, by member id and Duck id; the hash below is only the fallback before a Pond has loaded. */
const assigned = new Map<string, { c: string; soft: string }>();
export function setCrewColours(state: {
  members: { userId: string; color?: { c: string; soft: string } }[];
  ducks: { id: string; color?: { c: string; soft: string } }[];
}): void {
  for (const m of state.members) if (m.color) assigned.set(m.userId, m.color);
  for (const d of state.ducks) if (d.color) assigned.set(d.id, d.color);
}
export const crewStyle = (key: string): Record<string, string> => {
  const given = assigned.get(key);
  if (given) return { "--c": given.c, "--soft": given.soft };
  const p = CREW[hash(key) % CREW.length]!;
  return { "--c": p.c, "--soft": p.soft };
};
/** Deep colours for a Pond's card, by Pond id. */
const POND_COLOURS = ["#2B3A67", "#13877B", "#B03A5E", "#5B4BC4", "#2A6FB8", "#A24E1E"];
export const pondColour = (id: string): string => POND_COLOURS[hash(id) % POND_COLOURS.length]!;

export const initials = (name: string): string => {
  const w = name.trim().split(/\s+/).filter(Boolean);
  return ((w[0]?.[0] ?? "?") + (w.length > 1 ? (w.at(-1)?.[0] ?? "") : "")).toUpperCase();
};
export function Avatar({ name, uid, big }: { name: string; uid: string; big?: boolean }) {
  return (
    <span class={`avatar${big ? " big" : ""}`} style={crewStyle(uid)} aria-hidden="true">
      {initials(name)}
    </span>
  );
}
/** The brand duck silhouette, tinted by its person's colour. Inline SVG: it paints with the page, with nothing to fetch. */
export function DuckGlyph({ uid, small }: { uid: string; small?: boolean }) {
  return (
    <svg
      class={`duckglyph${small ? " small" : ""}`}
      style={crewStyle(uid)}
      viewBox={DUCK_VIEWBOX}
      fill="currentColor"
      aria-hidden="true"
    >
      {DUCK_PATHS.map((d) => (
        <path key={d.slice(0, 24)} d={d} />
      ))}
    </svg>
  );
}
