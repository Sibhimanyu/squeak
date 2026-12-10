import { useEffect, useState } from "preact/hooks";
import type { Api } from "../api.js";
import { PASTE_LINE, ago, pondOrder, summarise, type PondSummary } from "../model.js";
import type { Me, Pond } from "../types.js";
import { Triangle } from "../marks.js";
import { CopyLine } from "./copy.js";

/** Reads each Pond's state and its newest event (two calls, a few at a time) so the list can say what is going on. */
async function summaries(api: Api, ponds: Pond[], me: Me): Promise<PondSummary[] | "unauthorized" | "unreachable"> {
  const out: PondSummary[] = [];
  for (let i = 0; i < ponds.length; i += 4) {
    const batch = await Promise.all(
      ponds.slice(i, i + 4).map(async (p): Promise<PondSummary | "unauthorized" | "unreachable"> => {
        const st = await api.state(p.id);
        if (st.status === "unauthorized") return "unauthorized";
        if (st.status !== "ok")
          return {
            id: p.id,
            name: p.name,
            remote: p.remote,
            role: p.role,
            activityAt: p.createdAt,
            working: 0,
            forMe: 0,
          };
        const last = await api.events(p.id, Math.max(0, st.value.seq - 1), 1);
        const at = last.status === "ok" ? (last.value.events.at(-1)?.at ?? 0) : 0;
        return summarise(st.value, at, me);
      }),
    );
    for (const b of batch) {
      if (typeof b === "string") return b;
      out.push(b);
    }
  }
  return pondOrder(out);
}

export function PondsList({ api, me, onEnded }: { api: Api; me: Me; onEnded: () => void }) {
  const [list, setList] = useState<PondSummary[] | null>(null);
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
  return (
    <main class="page">
      <h1>Ponds</h1>
      <ul class="ponds">
        {list.map((p) => (
          <li key={p.id}>
            <a href={`#/ponds/${p.id}/board`}>
              <span class="pname">{p.name}</span>
              <span class="muted remote">{p.remote}</span>
              <span class="pmeta">
                {p.forMe > 0 && (
                  <span class="forme" title={`${p.forMe} for you`}>
                    <Triangle />
                    {p.forMe} for you
                  </span>
                )}
                {p.working > 0 && <span class="muted">{p.working} working</span>}
                <span class="muted">{ago(p.activityAt, now)}</span>
              </span>
            </a>
          </li>
        ))}
      </ul>
    </main>
  );
}
