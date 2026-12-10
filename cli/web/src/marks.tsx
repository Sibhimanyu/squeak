// The state marks (DESIGN.md "State marks"): the pixel tide only while working, a triangle for waiting, nothing for idle.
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

const hueOf = (key: string): number => {
  let h = 0;
  for (const c of key) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  // the duck's yellow band (about 35 to 65 degrees) is left alone
  return 70 + (h % 290);
};
export function Avatar({ name }: { name: string }) {
  return (
    <span class="avatar" style={{ "--h": String(hueOf(name)) }} aria-hidden="true">
      {(name.trim()[0] ?? "?").toUpperCase()}
    </span>
  );
}
