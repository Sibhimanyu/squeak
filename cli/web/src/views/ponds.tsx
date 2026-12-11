import { useEffect, useState } from "preact/hooks";
import type { Api } from "../api.js";
import { PASTE_LINE, ago, askedOf, countText, pondOrder, summarise, type PondSummary } from "../model.js";
import type { Me, Pond, PondState, Question } from "../types.js";
import { Avatar, DuckGlyph, StateMark, Triangle, pondColour, setCrewColours } from "../marks.js";
import { AnswerBox } from "./answer.js";
import { CopyLine } from "./copy.js";

/** Reads each Pond's state and its newest event (two calls, a few at a time) so the list can say what is going on. */
interface Row {
  s: PondSummary;
  state: PondState | null;
}
async function summaries(api: Api, ponds: Pond[], me: Me): Promise<Row[] | "unauthorized" | "unreachable"> {
  const out: Row[] = [];
  for (let i = 0; i < ponds.length; i += 4) {
    const batch = await Promise.all(
      ponds.slice(i, i + 4).map(async (p): Promise<Row | "unauthorized" | "unreachable"> => {
        const st = await api.state(p.id);
        if (st.status === "unauthorized") return "unauthorized";
        if (st.status !== "ok")
          return {
            state: null,
            s: {
              id: p.id,
              name: p.name,
              remote: p.remote,
              role: p.role,
              activityAt: p.createdAt,
              working: 0,
              forMe: 0,
            },
          };
        const last = await api.events(p.id, Math.max(0, st.value.seq - 1), 1);
        const at = last.status === "ok" ? (last.value.events.at(-1)?.at ?? 0) : 0;
        setCrewColours(st.value);
        return { s: summarise(st.value, at, me), state: st.value };
      }),
    );
    for (const b of batch) {
      if (typeof b === "string") return b;
      out.push(b);
    }
  }
  const order = pondOrder(out.map((r) => r.s));
  return order.map((s) => out.find((r) => r.s.id === s.id)!);
}

export function PondsList({ api, me, onEnded }: { api: Api; me: Me; onEnded: () => void }) {
  const [list, setList] = useState<Row[] | null>(null);
  const [failed, setFailed] = useState(false);
  const load = async () => {
    setFailed(false);
    const r = await api.ponds();
    if (r.status === "unauthorized") return onEnded();
    if (r.status !== "ok") return setFailed(true);
    const s = await summaries(api, r.value, me);
    if (s === "unauthorized") return onEnded();
    if (s === "unreachable") return setFailed(true);
    setList(s);
  };
  useEffect(() => void load(), []);

  if (failed)
    return (
      <main class="page">
        <p>Squeak can't be reached right now.</p>
        <button class="primary" onClick={() => void load()}>
          Try again
        </button>
      </main>
    );
  if (!list)
    return (
      <main class="page">
        <p class="muted">Loading your Ponds.</p>
      </main>
    );
  if (!list.length)
    return (
      <main class="page empty">
        <h1>No Ponds yet</h1>
        <p class="muted">
          A Pond is made from the terminal, for one Git repository. Paste this to your agent to start one.
        </p>
        <CopyLine text={PASTE_LINE} />
      </main>
    );
  const now = Date.now();
  const needs: { pond: Pond | PondSummary; q: Question }[] = list.flatMap((r) =>
    r.state ? askedOf(r.state, me).map((q) => ({ pond: r.s, q })) : [],
  );
  const reload = async () => void (await load());
  return (
    <main class="page home">
      {needs.length > 0 && (
        <section class="needs" aria-label="Needs you">
          <h1>Needs you</h1>
          {needs.map(({ pond, q }) => (
            <div class="ask" key={`${pond.id}-${q.n}`}>
              <div class="who">
                <Triangle />
                <DuckGlyph uid={q.from.id} small />
                <span>
                  <b>{q.from.name}</b> in <a href={`#/ponds/${pond.id}/board`}>{pond.name}</a> is waiting for you
                </span>
              </div>
              <p class="q">{q.text}</p>
              <AnswerBox api={api} pondId={pond.id} q={q} onPosted={reload} onEnded={onEnded} button="Send answer" />
            </div>
          ))}
        </section>
      )}
      <h1>Your Ponds</h1>
      <ul class="pcards">
        {list.map(({ s: p, state }) => {
          const working = state ? state.ducks.filter((d) => d.status === "working") : [];
          return (
            <li key={p.id}>
              <a class="pc" href={`#/ponds/${p.id}/board`} style={{ "--pc": pondColour(p.id) }}>
                <div class="top">
                  <h3>{p.name}</h3>
                  <div class="mono remote">{p.remote}</div>
                </div>
                <div class="crewrow">
                  {(state?.members ?? []).map((m) => (
                    <Avatar key={m.userId} name={m.name} uid={m.userId} big />
                  ))}
                </div>
                <div class="body">
                  {state && <p class="counts">{countText(state.counts)}</p>}
                  {working.map((d) => (
                    <div class="wrow" key={d.id}>
                      <DuckGlyph uid={d.id} small />
                      <span>
                        <b>{d.name}</b> {d.doing ?? d.intent ?? ""}
                      </span>
                      <StateMark mark="tide" />
                    </div>
                  ))}
                  {working.length === 0 && <span class="muted">Quiet. Last said {ago(p.activityAt, now)}.</span>}
                </div>
              </a>
            </li>
          );
        })}
      </ul>
    </main>
  );
}
