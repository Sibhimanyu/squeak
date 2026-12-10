import { claimOverlaps } from "../model.js";
import { DuckGlyph, crewStyle } from "../marks.js";
import type { PondData } from "./pond.js";

/** The Board: only when two Ducks' claimed paths meet. Claims otherwise live on the Duck cards. */
export function Board({ data }: { data: PondData }) {
  const overlaps = claimOverlaps(data.state.ducks);
  if (!overlaps.length) return null;
  return (
    <section class="lanes" aria-label="Board">
      <h2>Board: paths in both hands</h2>
      <ul>
        {overlaps.map((o) => (
          <li key={`${o.a.id}${o.pathA}${o.b.id}${o.pathB}`} class="lane">
            {[
              { d: o.a, p: o.pathA },
              { d: o.b, p: o.pathB },
            ].map(({ d, p }) => (
              <span class="side" key={d.id}>
                <DuckGlyph uid={d.owner.userId} small />
                <b>{d.name}</b>
                <span class="claim" style={crewStyle(d.owner.userId)}>
                  {p}
                </span>
              </span>
            ))}
          </li>
        ))}
      </ul>
    </section>
  );
}
