import { useEffect, useRef, useState } from "preact/hooks";
import {
  STATUS_LABEL,
  askedOf,
  ago,
  boardOrder,
  countText,
  harnessLabel,
  markOf,
  span,
  starterPrompt,
} from "../model.js";
import type { Api } from "../api.js";
import { mergeEvents } from "../model.js";
import { startPolling } from "../poller.js";
import { routeHash, type Tab } from "../router.js";

/** True on a phone-width screen: the Room goes below the People and the Questions for you go to the top. */
export function useNarrow(): boolean {
  const q = typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(max-width: 1000px)") : null;
  const [narrow, set] = useState(q?.matches ?? false);
  useEffect(() => {
    if (!q) return;
    const on = () => set(q.matches);
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, []);
  return narrow;
}
import type { BoardDuck, Invite, Me, Member, Pond, PondEvent, PondState } from "../types.js";
import { Room } from "./room.js";
import { FullRoom } from "./full-room.js";
import { MemberMenu } from "./member-menu.js";
import { Board } from "./board.js";
import { Tasks } from "./tasks.js";
import { InviteButton } from "./people.js";
import { PinnedQuestion } from "./answer.js";
import { CopyLine } from "./copy.js";
import { Avatar, DuckGlyph, StateMark, crewStyle, setCrewColours } from "../marks.js";

/** The relay holds the events request open this long (seconds) until something new arrives: one request per wait, not one per 4 s. */
const HOLD_SECONDS = 50;
/** The pause between one held request and the next. */
const GAP_MS = 300;
const STATE_EVERY_MS = 20_000;

export interface PondData {
  pond: Pond;
  members: Member[];
  invites: Invite[] | undefined;
  state: PondState;
  events: PondEvent[];
}

export function PondPage({
  api,
  me,
  id,
  tab,
  onEnded,
}: {
  api: Api;
  me: Me;
  id: string;
  tab: Tab;
  onEnded: () => void;
}) {
  const [data, setData] = useState<PondData | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const live = useRef<{ data: PondData | null; stateAt: number }>({ data: null, stateAt: 0 });

  /** `hold`: wait on the relay for new events (the live loop); a reload after a post or the first look never waits. */
  const refresh = async (full: boolean, hold = false) => {
    const cur = live.current.data;
    const stateDue = full || !cur || Date.now() - live.current.stateAt > STATE_EVERY_MS;
    const after = cur ? (cur.events.at(-1)?.seq ?? 0) : null;
    const [ev, st, detail] = await Promise.all([
      after === null ? Promise.resolve(null) : api.events(id, after, 200, hold ? HOLD_SECONDS : 0),
      stateDue ? api.state(id) : Promise.resolve(null),
      full || !cur ? api.pond(id) : Promise.resolve(null),
    ]);
    for (const r of [ev, st, detail]) {
      if (r && r.status === "unauthorized") return onEnded();
      if (r && r.status === "refused") return setProblem(r.message);
    }
    // The held request can outlive a reload that ran meanwhile: build on what is on screen now, not on what it started with.
    let next = live.current.data ?? cur;
    if (st && st.status === "ok") {
      live.current.stateAt = Date.now();
      if (!next) {
        // First load: the newest 200 events, so a long Room opens at its end.
        const first = await api.events(id, Math.max(0, st.value.seq - 200), 200);
        if (first.status !== "ok") return setProblem("Squeak can't be reached right now.");
        const d = detail && detail.status === "ok" ? detail.value : null;
        if (!d) return setProblem("Squeak can't be reached right now.");
        next = { pond: d.pond, members: d.members, invites: d.invites, state: st.value, events: first.value.events };
      } else next = { ...next, state: st.value };
    }
    if (next && ev && ev.status === "ok" && ev.value.events.length) {
      const merged = mergeEvents(next.events, ev.value.events);
      if (merged !== next.events) {
        next = { ...next, events: merged };
        // New events change the Board and Tasks: read them now rather than at the next 20 s.
        const again = await api.state(id);
        if (again.status === "ok") next = { ...next, state: again.value };
        live.current.stateAt = Date.now();
      }
    }
    if (next && detail && detail.status === "ok")
      next = { ...next, pond: detail.value.pond, members: detail.value.members, invites: detail.value.invites };
    if (next && next !== live.current.data) {
      live.current.data = next;
      setCrewColours({ members: [...next.state.members, ...next.members], ducks: next.state.ducks });
      setData(next);
    }
    setProblem(null);
  };

  useEffect(() => startPolling(() => refresh(false, true), GAP_MS, document), [id]);

  if (problem && !data)
    return (
      <main class="page">
        <p>{problem}</p>
        <a href="#/ponds">Back to your Ponds</a>
      </main>
    );
  if (!data)
    return (
      <main class="page">
        <p class="muted">Opening the Pond.</p>
      </main>
    );

  const reload = () => refresh(true);
  if (tab === "room") return <FullRoom api={api} me={me} data={data} onPosted={reload} onEnded={onEnded} />;
  return <Crew api={api} me={me} data={data} id={id} tab={tab} reload={reload} onEnded={onEnded} />;
}

function Crew({
  api,
  me,
  data,
  id,
  tab,
  reload,
  onEnded,
}: {
  api: Api;
  me: Me;
  data: PondData;
  id: string;
  tab: Tab;
  reload: () => Promise<void>;
  onEnded: () => void;
}) {
  const narrow = useNarrow();
  const [removed, setRemoved] = useState<string | null>(null);
  const asked = askedOf(data.state, me);
  const ducks = boardOrder(data.state.ducks);
  const now = Date.now();
  // Everyone with a seat in the Pond, then anyone who only owns a Duck here.
  const people = [
    ...data.members.map((m) => ({
      userId: m.userId,
      name: m.name,
      role: m.role as string,
      github: m.github,
      noAccess: m.repoAccess === "none",
      watching: m.watching?.map((w) => w.name).join(", ") ?? "",
    })),
  ];
  for (const d of ducks)
    if (!people.some((p) => p.userId === d.owner.userId))
      people.push({
        userId: d.owner.userId,
        name: d.owner.name,
        role: "",
        github: undefined,
        noAccess: false,
        watching: "",
      });
  const taskOf = (d: BoardDuck) => (d.task === undefined ? undefined : data.state.tasks.find((t) => t.n === d.task));
  return (
    <main class="pond">
      <div class="phero">
        <div class="in">
          <div class="id">
            <a class="back" href="#/ponds">
              &larr; Your Ponds
            </a>
            <h1>{data.pond.name}</h1>
            <div class="mono remote">{data.pond.remote}</div>
            <p class="counts">{countText(data.state.counts)}</p>
            {data.state.cliq && data.state.cliq.state !== "setting_up" && (
              <p class="cliq-note" role="status">
                {data.state.cliq.state === "paused"
                  ? `Cliq mirror to #${data.state.cliq.channel} is paused`
                  : `Mirrored to Cliq #${data.state.cliq.channel}`}
              </p>
            )}
          </div>
          <InviteButton api={api} data={data} onChanged={reload} onEnded={onEnded} />
        </div>
      </div>
      {data.state.paused && (
        <p class="paused-note" role="status">
          Ducks paused &mdash; say anything to resume. Write in the Room and they carry on.
        </p>
      )}
      <div class="layout">
        <div class="crew-col">
          {narrow &&
            asked.map((q) => (
              <PinnedQuestion key={q.n} api={api} pondId={id} q={q} onPosted={reload} onEnded={onEnded} />
            ))}
          {removed && (
            <p class="removed-note" role="status">
              {removed} was removed.
              {data.pond.remote.startsWith("github.com/")
                ? ` They still have GitHub access to ${data.pond.remote.replace(/^github\.com\//, "")}; ask your agent to remove it.`
                : ""}
            </p>
          )}
          <h2>People and their Ducks</h2>
          <div class="crew">
            {people.map((p) => {
              const mine = ducks.filter((d) => d.owner.userId === p.userId);
              return (
                <section class="person" style={crewStyle(p.userId)} key={p.userId}>
                  <div class="ph">
                    <Avatar name={p.name} uid={p.userId} big />
                    <div>
                      <b>{p.name}</b>
                      <span class="muted">
                        {[p.role === "owner" ? "Owner" : p.role ? "Member" : "", p.userId === me.userId ? "you" : ""]
                          .filter(Boolean)
                          .join(", ")}
                      </span>
                      {p.watching && <span class="muted small">Watching on {p.watching}</span>}
                      {(p.github || p.noAccess) && (
                        <span class="muted small">
                          {[p.github ? `@${p.github}` : "", p.noAccess ? "No repo access yet" : ""]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      )}
                    </div>
                  </div>
                  {data.pond.role === "owner" && p.role === "member" && p.userId !== me.userId && (
                    <MemberMenu
                      api={api}
                      pondId={id}
                      userId={p.userId}
                      name={p.name}
                      onRemoved={async (name) => {
                        setRemoved(name);
                        await reload();
                      }}
                      onEnded={onEnded}
                    />
                  )}
                  {p.userId === me.userId &&
                    (mine.length === 0 ? (
                      <div class="starter">
                        <b>Start an agent</b>
                        <p class="muted small">
                          Paste this into any coding agent (Claude Code, Codex, Cursor, Gemini).
                        </p>
                        <CopyLine text={starterPrompt(data.pond.remote)} />
                      </div>
                    ) : (
                      <details class="starter more">
                        <summary>Start another agent</summary>
                        <CopyLine text={starterPrompt(data.pond.remote)} />
                      </details>
                    ))}
                  {mine.length === 0 && p.userId !== me.userId && <p class="muted none">No Ducks right now.</p>}
                  {mine.map((d) => {
                    const t = taskOf(d);
                    return (
                      <article class="duckcard" key={d.id}>
                        <div class="t">
                          <DuckGlyph uid={d.id} />
                          <b>{d.name}</b>
                          <span class="muted">{harnessLabel(d.harness)}</span>
                          <span class="slot">
                            <StateMark mark={markOf(d.status)} />
                            <span class={`status ${d.status}`}>{STATUS_LABEL[d.status]}</span>
                          </span>
                        </div>
                        {d.doing ? (
                          <p class="g">{d.doing}</p>
                        ) : d.intent ? (
                          <p class="g muted">{d.intent}</p>
                        ) : (
                          <p class="g muted">No goal set</p>
                        )}
                        {d.since && d.status !== "away" && <p class="muted small">On this for {span(d.since, now)}</p>}
                        {d.update && (
                          <p class="update small">
                            <span class="muted">{ago(d.update.at, now)}</span> {d.update.text}
                          </p>
                        )}
                        {(d.branch || d.claim.length > 0) && (
                          <div class="chips">
                            {d.branch && <span class="chip">{d.branch}</span>}
                            {d.claim.map((c) => (
                              <span class="chip" key={c} title="Claimed path">
                                {c}
                              </span>
                            ))}
                          </div>
                        )}
                        {d.task !== undefined && (
                          <a class="task-chip" href={routeHash({ name: "pond", id, tab: "tasks" })}>
                            <span class={`tag ${t?.state ?? ""}`}>{t ? t.state : "Task"}</span>
                            Task #{d.task}
                            {t ? `: ${t.title}` : ""}
                          </a>
                        )}
                        {d.status === "away" && <p class="muted small">Seen {ago(d.lastSeen, now)}</p>}
                        {d.unpushed && <p class="muted small">Not pushed yet: this work is only on their computer.</p>}
                      </article>
                    );
                  })}
                </section>
              );
            })}
          </div>
          <Board data={data} />
          {tab === "tasks" && (
            <section class="tasks-sec" aria-label="Tasks">
              <div class="sect">
                <h2>Tasks</h2>
                <a href={routeHash({ name: "pond", id, tab: "board" })}>Close</a>
              </div>
              <Tasks api={api} me={me} data={data} onPosted={reload} onEnded={onEnded} />
            </section>
          )}
        </div>
        <Room api={api} me={me} data={data} onPosted={reload} onEnded={onEnded} pinQuestions={!narrow} />
      </div>
    </main>
  );
}
