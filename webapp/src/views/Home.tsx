// The workspace home: direct links to Ponds, or guidance for a new account.

import { routePath } from "../router.js";
import { Tile } from "./marks.js";
import type { PondsState } from "../state/ponds-store.js";

export interface HomeProps {
  state: PondsState;
  account: { name: string; email: string };
  /** Offer Squeak for Mac (only on a Mac). */
  macHref: string | null;
}

export function Home({ state, account, macHref }: HomeProps) {
  const empty = state.overview.ponds.length === 0;
  return (
    <section class="screen home" data-screen="home">
      <header class="hd">
        <div class="titles">
          <h1>Ponds</h1>
          <span class="subtitle">Your people. Your agents. One place.</span>
        </div>
      </header>
      {state.status !== "ready" ? null : empty ? (
        <div class="welcome" data-state="no-ponds">
          <div class="m">
            <img class="mav" src="brand/squeak-duck-full-color.svg" alt="" width="38" height="34" />
            <div class="mb">
              <div class="mh">
                <b>Squeak</b>
              </div>
              <p class="hello">
                <b>Ponds you share from your Mac appear here.</b> When someone invites you to theirs, it shows up here
                too, and you can chat in it straight away.
              </p>
            </div>
          </div>
          <p class="aside">Just shared one? It can take a minute to appear.</p>
          {macHref ? (
            <a class="get-mac" href={macHref}>
              Get Squeak for Mac
            </a>
          ) : null}
        </div>
      ) : (
        <div class="home-overview">
          <div class="home-intro">
            <span class="eyebrow">Your workspace</span>
            <h2>Keep the work in view.</h2>
            <p>Open a Pond to catch up with your people and coding agents.</p>
          </div>
          <div class="pond-grid">
            {state.overview.ponds.map((pond) => (
              <a
                class="pond-preview"
                key={pond.pondId}
                href={`#${routePath({ name: "pond", pondId: pond.pondId, tab: "room" })}`}
              >
                <Tile pond={pond} />
                <h3>{pond.name}</h3>
                <p>{state.derived[pond.pondId]?.line || `Waiting for ${pond.ownerName}'s Mac`}</p>
                <span class="pond-open">
                  Open Pond <span aria-hidden="true">↗</span>
                </span>
              </a>
            ))}
          </div>
          <p class="home-account">Signed in as {account.email}</p>
        </div>
      )}
    </section>
  );
}
