import { type Api, ApiError, createApi, explain } from "./api.js";
import { flag, type Args } from "./args.js";
import { type Stored, requireLogin } from "./config.js";
import type { Ctx } from "./context.js";
import { CliError } from "./errors.js";
import { type Repo, requireRepo, snapshot } from "./git.js";
import { type LocalDuck, type LocalState, pickDuck, readState, writeState } from "./state.js";
import type { EventRec, Warning } from "./types.js";

/** What a command needs: who is signed in, which folder, which Pond, which Duck. Built per command. */
export interface Session {
  c: Ctx;
  a: Args;
  login: Stored;
  api: Api;
  /** A relay call with errors turned into plain sentences. */
  call: <T = Record<string, unknown>>(method: string, path: string, body?: unknown) => Promise<T>;
  repo: Repo;
  st: LocalState;
  save: () => Promise<void>;
  pond: () => { id: string; name: string; remote: string };
  duck: () => LocalDuck;
  /** A call that acts as the Duck (its heartbeat). A Duck the relay no longer knows is dropped from local state. */
  asDuck: <T = Record<string, unknown>>(method: string, path: string, body?: unknown) => Promise<T>;
  beat: () => Promise<void>;
  post: (
    kind: string,
    fields?: Record<string, unknown>,
  ) => Promise<{ event: EventRec; warnings: Warning[]; routed?: { to: { name: string }; why: string } }>;
}

export async function openSession(c: Ctx, a: Args, login?: Stored): Promise<Session> {
  const stored = login ?? (await requireLogin(c));
  const repo = await requireRepo(c);
  const st = await readState(repo.gitDir);
  const api = createApi(c, stored.token);
  const s: Session = {
    c,
    a,
    login: stored,
    api,
    call: async (method, path, body) => {
      const r = await callPlain(api, method, path, body);
      await annotate(s, r);
      return r as never;
    },
    repo,
    st,
    save: () => writeState(repo.gitDir, st),
    pond() {
      if (!st.pond) {
        throw new CliError(
          "This folder has no Pond yet.",
          "Run `squeak start` (or `squeak join <owner/repo>` if someone invited you).",
          "no_pond",
          true,
        );
      }
      return st.pond;
    },
    duck: () => pickDuck(st, flag(a, "as") ?? c.env["SQUEAK_DUCK"]),
    async asDuck<T>(method: string, path: string, body?: unknown) {
      const duck = s.duck();
      try {
        const r = await api.call<T>(method, path, { duck: duck.id, ...(body === undefined ? {} : { body }) });
        await annotate(s, r.body);
        return r.body;
      } catch (err) {
        if (err instanceof ApiError && err.code === "duck_gone") {
          st.ducks = st.ducks.filter((d) => d.id !== duck.id);
          await s.save();
          throw new CliError(
            `${duck.name} has left the Pond.`,
            "Run `squeak hello` to come back as a new Duck.",
            "duck_gone",
            true,
          );
        }
        throw explain(err);
      }
    },
    async beat() {
      const duck = s.duck();
      const snap = await snapshot(c);
      try {
        await s.asDuck("POST", `/cli/ponds/${s.pond().id}/ducks/${duck.id}/beat`, snap);
      } catch (err) {
        if (err instanceof CliError && err.code === "duck_gone") throw err;
        // A missed heartbeat must not fail the command.
      }
    },
    async post(kind, fields = {}) {
      const person = a.flags["person"] === true;
      const body = { kind, ...(person ? { person: true } : {}), ...fields };
      return s.asDuck(`POST`, `/cli/ponds/${s.pond().id}/events`, body);
    },
  };
  return s;
}

export async function callPlain<T>(api: Api, method: string, path: string, body?: unknown): Promise<T> {
  try {
    return (await api.call<T>(method, path, body === undefined ? {} : { body })).body;
  } catch (err) {
    throw explain(err);
  }
}

interface Anon {
  id?: unknown;
  name?: unknown;
  owner?: unknown;
  harness?: unknown;
}

function missingHarness(value: unknown, into: Anon[] = []): Anon[] {
  if (Array.isArray(value)) for (const v of value) missingHarness(v, into);
  else if (value && typeof value === "object") {
    const o = value as Anon;
    if (typeof o.id === "string" && typeof o.name === "string" && o.owner && o.harness === undefined) into.push(o);
    for (const v of Object.values(value)) if (v && typeof v === "object") missingHarness(v, into);
  }
  return into;
}

/** The relay names a Duck in events as {id, name, owner}; the harness ("Priya's Codex") comes from the Pond's Ducks.
 * Fill it in from this folder's own Ducks, from the response itself, or from one read of the Pond's state. */
export async function annotate(s: Session, body: unknown): Promise<void> {
  const missing = missingHarness(body);
  if (!missing.length) return;
  const known = new Map<string, string>(s.st.ducks.map((d) => [d.id, d.harness]));
  const fromList = (list: unknown) => {
    if (Array.isArray(list))
      for (const d of list as Anon[])
        if (typeof d.id === "string" && typeof d.harness === "string") known.set(d.id, d.harness);
  };
  fromList((body as { ducks?: unknown }).ducks);
  if (missing.some((m) => !known.has(m.id as string)) && s.st.pond) {
    try {
      const state = await s.api.call<{ ducks?: unknown }>("GET", `/cli/ponds/${s.st.pond.id}/state`);
      fromList(state.body.ducks);
    } catch {
      // Without the harness the label says "agent"; the line still names who did it.
    }
  }
  for (const m of missing) {
    const h = known.get(m.id as string);
    if (h) m.harness = h;
  }
}
