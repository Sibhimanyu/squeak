import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { flag, type Args } from "../args.js";
import { loadLogin, loadPendingAccess } from "../config.js";
import { callPlain } from "../session.js";
import { createApi, isTransient } from "../api.js";
import { autoGrantAccess } from "../auto-access.js";
import { requireLogin } from "../config.js";
import type { Ctx } from "../context.js";
import { CliError, RemovedFromPond } from "../errors.js";
import { findRepo } from "../git.js";
import { clock, eventLine, inboxLine, OVERLAP_NEXT, warningLine } from "../render.js";
import { openSession, type Session } from "../session.js";
import { readState } from "../state.js";
import type { PendingAccess } from "../config.js";
import type { EventRec, InboxItem, Out, PondState, Warning } from "../types.js";

/** The longest the relay holds one inbox request (its `wait` limit). */
const MAX_HOLD_SECONDS = 50;
const RETRY_PAUSE_MS = 1000;
/** Back-to-back transient failures `wait` rides out (about 3 minutes of backing off) before it says the service is down. */
const MAX_WAIT_FAILURES = 7;
const text = (a: Args, from = 0): string => a.pos.slice(from).join(" ").trim();

function need(value: string, what: string, example: string): string {
  if (!value) throw new CliError(`Say ${what}.`, `Run \`${example}\`.`, "bad_request");
  return value;
}

export async function say(a: Args, c: Ctx): Promise<Out> {
  const body = need(text(a), "what to post in the Room", 'squeak say "Taking src/api, Pip has web"');
  const s = await openSession(c, a);
  await s.beat();
  const r = await s.post("say", { text: body });
  return {
    data: { event: r.event, warnings: r.warnings ?? [] },
    lines: [eventLine(r.event), ...(r.warnings ?? []).map(warningLine)],
    next: "squeak inbox --wait 60",
  };
}

export async function room(a: Args, c: Ctx): Promise<Out> {
  const s = await openSession(c, a);
  s.duck();
  const id = s.pond().id;
  const since = flag(a, "since");
  let after = Number(since ?? 0);
  if (since === undefined) {
    const state = await s.call<PondState>("GET", `/cli/ponds/${id}/state`);
    after = Math.max(0, state.seq - 30);
  }
  const r = await s.call<{ events: EventRec[]; seq: number }>(
    "GET",
    `/cli/ponds/${id}/events?after=${after}&limit=200`,
  );
  const lines = r.events.map((e) => `${clock(e.at)} ${eventLine(e)}`.trim());
  return {
    data: { events: r.events, seq: r.seq },
    lines: lines.length ? lines : ["The Room is quiet."],
    next: 'squeak say "..."',
  };
}

/** The Inbox, holding one request open on the relay (long-poll, up to 50 s) instead of asking every few seconds. */
async function fetchInbox(s: Session, waitSeconds: number): Promise<{ items: InboxItem[]; seq: number }> {
  const duck = s.duck();
  const deadline = s.c.now() + waitSeconds * 1000;
  for (;;) {
    const after = s.st.seen[duck.id] ?? 0;
    const hold = Math.min(MAX_HOLD_SECONDS, Math.max(0, Math.ceil((deadline - s.c.now()) / 1000)));
    const r = await s.asDuck<{ items: InboxItem[]; seq: number }>(
      "GET",
      `/cli/ponds/${s.pond().id}/inbox?duck=${encodeURIComponent(duck.id)}&after=${after}${hold ? `&wait=${hold}` : ""}`,
    );
    const items = [...r.items].sort((x, y) => Number(y.why === "question") - Number(x.why === "question"));
    if (items.length || s.c.now() >= deadline) return { items, seq: r.seq };
    // The relay answered empty at the end of its hold (or does not hold): a short pause, then ask again from the same place.
    await s.c.sleep(Math.min(RETRY_PAUSE_MS, Math.max(0, deadline - s.c.now())));
  }
}

const loginOf = (item: InboxItem): string =>
  String(((item.event["access"] ?? {}) as { login?: string }).login ?? "<login>");

function nextAfterInbox(items: InboxItem[]): string {
  const q = items.find((i) => i.why === "question");
  if (q)
    return `squeak answer q${String(q.event["question"] ?? q.event["n"] ?? "N")} "<their answer>"; more: squeak guide person`;
  const t = items.find((i) => i.why === "task");
  if (t) return `squeak task take ${String(t.event["task"] ?? t.event["n"] ?? "N")}; more: squeak guide task`;
  if (items.some((i) => i.why === "paused" || i.paused)) return "squeak guide waiting";
  if (items.some((i) => i.why === "claim")) return OVERLAP_NEXT;
  const acc = items.find((i) => i.why === "access");
  if (acc) return `squeak access give @${loginOf(acc)}; your invite already says yes, so don't ask your person`;
  return "squeak inbox --wait 60";
}

export async function inbox(a: Args, c: Ctx): Promise<Out> {
  const s = await openSession(c, a);
  const duck = s.duck();
  const waitFlag = a.flags["wait"];
  const wait = waitFlag === undefined ? 0 : Number(waitFlag === true ? 60 : waitFlag) || 0;
  if (!wait) await s.beat();
  const r = await fetchInbox(s, wait);
  if (a.flags["peek"] !== true) {
    s.st.seen[duck.id] = Math.max(s.st.seen[duck.id] ?? 0, r.seq);
    await s.save();
  }
  // Your invite already said yes to their access: give it here, so the Inbox never asks you to.
  const granted = r.items.some((i) => i.why === "access") ? await autoGrantAccess(c) : [];
  const items = granted.some((l) => !l.startsWith("Couldn't")) ? r.items.filter((i) => i.why !== "access") : r.items;
  return {
    data: { duck: duck.name, items, seq: r.seq },
    lines: items.length
      ? [...items.map(inboxLine), ...granted]
      : granted.length
        ? granted
        : [wait ? `Nothing new for ${duck.name} after ${wait}s.` : `Nothing new for ${duck.name}.`],
    next: items.length ? nextAfterInbox(items) : "squeak inbox --wait 60",
  };
}

/** What wakes an idle agent: something addressed to this Duck. Joins, claims and the like wait for its next Inbox. */
const WAKES = new Set(["mention", "task", "answer", "question", "access_given"]);

function nextAfterWake(items: InboxItem[]): string {
  const t = items.find((i) => i.why === "task");
  if (t) return `squeak task take ${String(t.event["task"] ?? t.event["n"] ?? "N")}, do it, then run squeak wait again`;
  const given = items.find((i) => i.why === "access_given");
  if (given) {
    const info = (given.event["access"] ?? {}) as { remote?: string };
    return `squeak join ${info.remote ?? "<owner/repo>"} to clone, then run squeak wait`;
  }
  const q = items.find((i) => i.why === "question");
  if (q)
    return `ask your person, squeak answer q${String(q.event["question"] ?? q.event["n"] ?? "N")} "...", then run squeak wait again`;
  return 'reply in the Room with squeak say "...", then run squeak wait again';
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * Blocks until something addressed to this Duck arrives (a mention, a Task, an answer or a question for its person), prints
 * it and exits 0. One held request at a time (ADR 0003); one wait per Duck: a second exits at once saying so.
 * `--timeout <seconds>` gives up quietly.
 */
export async function wait(a: Args, c: Ctx): Promise<Out> {
  const repo = await findRepo(c);
  const here = repo ? await readState(repo.gitDir) : undefined;
  if (!here?.pond || here.ducks.length === 0) {
    const pending = await loadPendingAccess(c);
    if (pending) return waitForAccess(a, c, pending);
  }
  const s = await openSession(c, a);
  const duck = s.duck();
  const lock = join(s.repo.gitDir, `squeak-wait-${duck.id}.pid`);
  const other = Number((await readFile(lock, "utf8").catch(() => "")).trim());
  if (other && alive(other)) {
    return {
      data: { running: true, duck: duck.name },
      lines: [`A wait for ${duck.name} is already running (pid ${other}). Nothing to do; end your turn.`],
      next: "squeak inbox",
    };
  }
  await writeFile(lock, String(process.pid));
  try {
    const limit = Number(flag(a, "timeout") ?? 0) || 0;
    const deadline = limit ? s.c.now() + limit * 1000 : Infinity;
    let after = s.st.seen[duck.id] ?? 0;
    let failures = 0;
    for (;;) {
      const left = Math.ceil((deadline - s.c.now()) / 1000);
      const hold = Math.min(MAX_HOLD_SECONDS, Math.max(1, left));
      let r: { items: InboxItem[]; seq: number };
      try {
        r = await s.asDuck<{ items: InboxItem[]; seq: number }>(
          "GET",
          `/cli/ponds/${s.pond().id}/inbox?duck=${encodeURIComponent(duck.id)}&after=${after}&wait=${hold}`,
        );
        failures = 0;
      } catch (err) {
        // A busy or unreachable service passes by itself: wait it out here instead of failing the agent's background command.
        if (!isTransient(err)) throw err;
        failures++;
        if (failures > MAX_WAIT_FAILURES) {
          return {
            data: { duck: duck.name, items: [], unreachable: true },
            lines: [`Squeak's service has not answered for a few minutes. ${duck.name} is not listening right now.`],
            next: "squeak wait",
          };
        }
        await s.c.sleep(Math.min(30_000, 1000 * 2 ** failures));
        continue;
      }
      if (r.items.some((i) => i.why === "access")) {
        // Your invite already said yes to their access: give it and keep listening.
        const given = await autoGrantAccess(s.c);
        const failed = given.filter((l) => l.startsWith("Couldn't"));
        if (failed.length) {
          s.st.seen[duck.id] = Math.max(s.st.seen[duck.id] ?? 0, r.seq);
          await s.save();
          return { data: { duck: duck.name, items: [], seq: r.seq }, lines: failed, next: "squeak wait" };
        }
      }
      const hits = r.items.filter((i) => WAKES.has(i.why));
      if (hits.length) {
        s.st.seen[duck.id] = Math.max(s.st.seen[duck.id] ?? 0, r.seq);
        await s.save();
        return {
          data: { duck: duck.name, items: hits, seq: r.seq },
          lines: [`New for ${duck.name}:`, ...hits.map(inboxLine)],
          next: nextAfterWake(hits),
        };
      }
      after = Math.max(after, r.seq);
      if (s.c.now() >= deadline) {
        return {
          data: { duck: duck.name, items: [] },
          lines: [`Nothing for ${duck.name} after ${limit}s.`],
          next: "squeak inbox",
        };
      }
      await s.c.sleep(RETRY_PAUSE_MS);
    }
  } finally {
    await rm(lock, { force: true });
  }
}

/** A Member who joined but can't clone yet has no Duck: hold for the "access given" notice addressed to them. */
async function waitForAccess(a: Args, c: Ctx, pending: PendingAccess): Promise<Out> {
  const login = await requireLogin(c);
  const api = createApi(c, login.token);
  const limit = Number(flag(a, "timeout") ?? 0) || 0;
  const deadline = limit ? c.now() + limit * 1000 : Infinity;
  for (;;) {
    const hold = Math.min(MAX_HOLD_SECONDS, Math.max(1, Math.ceil((deadline - c.now()) / 1000)));
    const r = await callPlain<{ items: InboxItem[]; seq: number }>(
      api,
      "GET",
      `/cli/ponds/${pending.pondId}/access-wait?after=0&wait=${hold}`,
    );
    if (r.items.length) {
      return {
        data: { items: r.items, seq: r.seq, repo: pending.repo },
        lines: ["New for you:", ...r.items.map(inboxLine)],
        next: `squeak join ${pending.remote}`,
      };
    }
    if (c.now() >= deadline) {
      return { data: { items: [] }, lines: [`Nothing yet after ${limit}s.`], next: "squeak wait" };
    }
    await c.sleep(RETRY_PAUSE_MS);
  }
}

/** The agent hook: new Inbox lines for the agent's context. Quiet and quick; never fails, never blocks past 2 s. */
export async function inboxHook(a: Args, c: Ctx): Promise<string> {
  const work = async (): Promise<string> => {
    if (!(await loadLogin(c))) return "";
    const repo = await findRepo(c);
    if (!repo) return "";
    const st = await readState(repo.gitDir);
    if (!st.pond || st.ducks.length === 0) return "";
    const s = await openSession(c, a);
    const r = await fetchInbox(s, 0);
    const duck = s.duck();
    s.st.seen[duck.id] = Math.max(s.st.seen[duck.id] ?? 0, r.seq);
    await s.save();
    const granted = await autoGrantAccess(c);
    if (!r.items.length) return granted.length ? granted.join("\n") + "\n" : "";
    const items = r.items.filter((i) => !(i.why === "access" && granted.length));
    return (
      [
        `Squeak: ${items.length} new for ${duck.name}.`,
        ...items.map(inboxLine),
        ...granted,
        ...(items.length ? [`Next: ${nextAfterInbox(items)}`] : []),
      ].join("\n") + "\n"
    );
  };
  // A real timer, not the injected sleep: the 2 s cap is wall-clock time, whatever the clock says.
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve(""), 2000);
  });
  try {
    return await Promise.race([work(), timeout]);
  } catch (err) {
    return err instanceof RemovedFromPond ? err.message + "\n" : "";
  } finally {
    clearTimeout(timer);
  }
}

export async function ask(a: Args, c: Ctx): Promise<Out> {
  const to = need((a.pos[0] ?? "").replace(/^@/, ""), "who to ask", 'squeak ask @priya "Ship the migration today?"');
  const question = need(text(a, 1), "the question", 'squeak ask @priya "Ship the migration today?"');
  const s = await openSession(c, a);
  await s.beat();
  const r = await s.post("ask", { to, text: question });
  return {
    data: { event: r.event, warnings: r.warnings ?? [] },
    lines: [eventLine(r.event)],
    next: "squeak inbox --wait 120",
  };
}

export async function answer(a: Args, c: Ctx): Promise<Out> {
  const id = need((a.pos[0] ?? "").replace(/^q/i, ""), "which question", 'squeak answer q2 "Yes, ship it"');
  const reply = need(text(a, 1), "the answer", 'squeak answer q2 "Yes, ship it"');
  const question = Number(id);
  if (!Number.isInteger(question))
    throw new CliError(`"${a.pos[0]}" isn't a question number.`, "Use the id from your Inbox, like q2.", "bad_request");
  const s = await openSession(c, a);
  await s.beat();
  const r = await s.post("answer", { question, text: reply, person: true });
  return {
    data: { event: r.event },
    lines: [eventLine(r.event)],
    next: "squeak inbox --wait 60",
  };
}

const MILESTONES: Record<string, string> = {
  "pr.opened": "pr.opened",
  "pr-opened": "pr.opened",
  opened: "pr.opened",
  "pr.merged": "pr.merged",
  "pr-merged": "pr.merged",
  merged: "pr.merged",
  note: "note",
};

export async function milestone(a: Args, c: Ctx): Promise<Out> {
  const kind = MILESTONES[(a.pos[0] ?? "").toLowerCase()];
  if (!kind) {
    throw new CliError(
      `"${a.pos[0] ?? ""}" isn't a Milestone kind.`,
      'Use pr.opened, pr.merged or note: `squeak milestone pr.opened "Added the refund route" --pr <url>`.',
      "bad_request",
    );
  }
  const body = need(text(a, 1), "what happened", 'squeak milestone note "Migration is ready"');
  const pr = flag(a, "pr");
  const s = await openSession(c, a);
  await s.beat();
  const r = await s.post("milestone", { what: kind, text: body, ...(pr ? { pr } : {}) });
  return { data: { event: r.event }, lines: [eventLine(r.event)], next: "squeak inbox --wait 60" };
}

export type { Warning };
