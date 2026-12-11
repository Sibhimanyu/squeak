import { useState } from "preact/hooks";
import type { Api } from "../api.js";
import { taskGroups } from "../model.js";
import type { Me, Task } from "../types.js";
import type { PondData } from "./pond.js";

const TITLES = { open: "Open", taken: "Taken", blocked: "Blocked", done: "Done" } as const;

export function Tasks({
  api,
  me,
  data,
  onPosted,
  onEnded,
}: {
  api: Api;
  me: Me;
  data: PondData;
  onPosted: () => Promise<void>;
  onEnded: () => void;
}) {
  const [title, setTitle] = useState("");
  const [to, setTo] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const targets = [
    ...data.state.ducks.map((d) => ({ value: d.name, label: `${d.name} (Duck)` })),
    ...data.members.map((m) => ({ value: m.name.replace(/\s+/g, ""), label: m.name })),
  ];
  const act = async (body: Record<string, unknown>): Promise<boolean> => {
    setBusy(true);
    setErr("");
    const r = await api.post(data.pond.id, body);
    setBusy(false);
    if (r.status === "unauthorized") {
      onEnded();
      return false;
    }
    if (r.status !== "ok") {
      setErr(r.status === "refused" ? r.message : "Squeak can't be reached right now. Try again.");
      return false;
    }
    await onPosted();
    return true;
  };
  const add = async (e: Event) => {
    e.preventDefault();
    if (!title.trim()) return;
    if (await act({ kind: "task.add", title: title.trim(), ...(to ? { to } : {}) })) {
      setTitle("");
      setTo("");
    }
  };
  const groups = taskGroups(data.state.tasks);
  return (
    <div class="tasks">
      <form class="add-task" onSubmit={add}>
        <input
          value={title}
          onInput={(e) => setTitle((e.currentTarget as HTMLInputElement).value)}
          placeholder="Add a Task"
          aria-label="Task title"
          maxLength={200}
        />
        <select
          value={to}
          onChange={(e) => setTo((e.currentTarget as HTMLSelectElement).value)}
          aria-label="Give it to"
        >
          <option value="">Anyone (Squeak routes it)</option>
          {targets.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </select>
        <button class="primary" disabled={busy || !title.trim()}>
          Add
        </button>
      </form>
      {err && (
        <p class="error" role="alert">
          {err}
        </p>
      )}
      {groups.length === 0 && <p class="muted pad">No Tasks yet.</p>}
      {groups.map((g) => (
        <section key={g.state}>
          <h3>
            {TITLES[g.state]} <span class="muted">{g.tasks.length}</span>
          </h3>
          <ul>
            {g.tasks.map((t) => (
              <li key={t.n} class={`task ${t.state}`}>
                <div>
                  <span class="muted mono">#{t.n}</span> {t.title}
                </div>
                <TaskMeta t={t} me={me} />
                {t.state !== "done" && (
                  <select
                    aria-label={`Give Task #${t.n}`}
                    value=""
                    onChange={(e) => {
                      const v = (e.currentTarget as HTMLSelectElement).value;
                      if (v) void act({ kind: "task.give", task: t.n, to: v });
                    }}
                  >
                    <option value="">Give to…</option>
                    {targets.map((x) => (
                      <option key={x.value} value={x.value}>
                        {x.label}
                      </option>
                    ))}
                  </select>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function TaskMeta({ t, me }: { t: Task; me: Me }) {
  const who = t.by
    ? t.by.owner.userId === me.userId
      ? `${t.by.name} (yours)`
      : `${t.by.name} (${t.by.owner.name})`
    : t.to
      ? `for ${t.to.name}`
      : "";
  return (
    <p class="muted small">
      {who}
      {t.away && t.by ? ` · ${t.by.name} is away` : ""}
      {t.reason ? ` · ${t.reason}` : ""}
      {t.pr ? (
        <>
          {" "}
          ·{" "}
          <a href={/^https?:\/\//.test(t.pr) ? t.pr : "#"} target="_blank" rel="noreferrer noopener">
            PR
          </a>
        </>
      ) : null}
    </p>
  );
}
