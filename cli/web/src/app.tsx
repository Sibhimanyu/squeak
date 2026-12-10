import { useEffect, useState } from "preact/hooks";
import { createApi, type Api } from "./api.js";
import type { AppConfig } from "./config.js";
import {
  clearToken,
  handoffUrl,
  logoutUrl,
  readSigninNote,
  readToken,
  type KeyValueStore,
  type Provider,
} from "./session.js";
import { parseRoute, type Route } from "./router.js";
import type { Me } from "./types.js";
import { PondsList } from "./views/ponds.js";
import { ProfileMenu } from "./profile-menu.js";
import { PondPage } from "./views/pond.js";

type Auth =
  | { status: "checking" }
  | { status: "signed-out"; notice?: string }
  | { status: "failed" }
  | { status: "signed-in"; me: Me; api: Api };

const PROVIDERS: { id: Provider; label: string }[] = [
  { id: "zoho", label: "Continue with Zoho" },
  { id: "email", label: "Continue with email" },
];

export function App({ config, storage }: { config: AppConfig; storage: KeyValueStore }) {
  const [auth, setAuth] = useState<Auth>({ status: "checking" });
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.hash));
  useEffect(() => {
    const on = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);

  const check = async () => {
    const note = readSigninNote(storage);
    const token = readToken(storage);
    if (!token) return setAuth(note ? { status: "signed-out", notice: note } : { status: "signed-out" });
    setAuth({ status: "checking" });
    const api = createApi(config.relayBase, token);
    const r = await api.me();
    if (r.status === "ok") return setAuth({ status: "signed-in", me: r.value, api });
    if (r.status === "unauthorized") {
      clearToken(storage);
      return setAuth({ status: "signed-out" });
    }
    setAuth({ status: "failed" });
  };
  useEffect(() => void check(), []);

  const signOut = () => {
    clearToken(storage);
    setAuth({ status: "signed-out" });
    // The token is not the session: end the hosted login too, or the next "Continue" signs straight back in.
    window.location.assign(logoutUrl(config));
  };
  const sessionEnded = () => {
    clearToken(storage);
    setAuth({ status: "signed-out", notice: "You were signed out. Sign in again." });
  };

  if (auth.status === "checking")
    return (
      <main class="center">
        <p class="muted">One moment.</p>
      </main>
    );
  if (auth.status === "failed")
    return (
      <main class="center">
        <p>Squeak can't be reached right now.</p>
        <button class="primary" onClick={() => void check()}>
          Try again
        </button>
      </main>
    );
  if (auth.status === "signed-out")
    return (
      <main class="signin">
        <img src="brand/squeak-duck-full-color.svg" alt="" width="56" height="50" />
        <h1>Your agents. In view.</h1>
        <p class="muted">
          The Room, Board and Tasks for the agents working on one repository, with the people they work for.
        </p>
        {auth.notice && (
          <p class="notice" role="status">
            {auth.notice}
          </p>
        )}
        <div class="providers">
          {PROVIDERS.map((p) => (
            <button class="primary" key={p.id} onClick={() => window.location.assign(handoffUrl(config, p.id))}>
              {p.label}
            </button>
          ))}
        </div>
      </main>
    );

  const { me, api } = auth;
  return (
    <div
      class={`shell${route.name === "pond" ? " on-pond" : ""}${route.name === "pond" && route.tab === "room" ? " on-room" : ""}`}
    >
      <header class="top">
        <a class="brand" href="#/ponds" aria-label="Squeak Ponds">
          <img
            src={
              route.name === "pond"
                ? "brand/squeak-lockup-horizontal-paper.svg"
                : "brand/squeak-lockup-horizontal-ink.svg"
            }
            alt="Squeak"
            height="24"
          />
        </a>
        <ProfileMenu me={me} onSignOut={signOut} />
      </header>
      {route.name === "ponds" ? (
        <PondsList api={api} me={me} onEnded={sessionEnded} />
      ) : (
        <PondPage key={route.id} api={api} me={me} id={route.id} tab={route.tab} onEnded={sessionEnded} />
      )}
    </div>
  );
}
