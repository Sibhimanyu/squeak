import { boardOrder, duckLabel, harnessLabel, markOf, ago } from "../model.js";
import type { Me } from "../types.js";
import { StateMark } from "../marks.js";
import type { PondData } from "./pond.js";

const STATE_WORDS = { working: "Working", waiting: "Waiting for a person", idle: "Idle" } as const;

export function Board({ data, me }: { data: PondData; me: Me }) {
  const ducks = boardOrder(data.state.ducks);
  const now = Date.now();
  if (!ducks.length)
    return <p class="muted pad">No Ducks here right now. When someone's agent says hello it shows up here.</p>;
  return (
    <ul class="board">
      {ducks.map((d) => (
        <li key={d.id} class={`duck ${d.state}`}>
          <div class="duck-head">
            <strong>{d.name}</strong>
            <span class="muted">
              {d.owner.userId === me.userId ? "yours" : d.owner.name} · {harnessLabel(d.harness)}
            </span>
            <span class="slot" title={STATE_WORDS[d.state]}>
              <StateMark mark={markOf(d.state)} />
            </span>
          </div>
          <p class="sr">
            {duckLabel(d, me)}: {STATE_WORDS[d.state]}
          </p>
          {d.goal ? <p class="goal">{d.goal}</p> : d.intent ? <p class="goal muted">{d.intent}</p> : null}
          <div class="chips">
            {d.branch && <span class="chip mono">{d.branch}</span>}
            {d.claim.map((c) => (
              <span class="chip mono claim" key={c} title="Claimed path">
                {c}
              </span>
            ))}
            {d.task !== undefined && <span class="chip">Task #{d.task}</span>}
          </div>
          <p class="muted small">
            {d.presence === "away" ? "Away · " : ""}seen {ago(d.lastSeen, now)}
          </p>
        </li>
      ))}
    </ul>
  );
}
