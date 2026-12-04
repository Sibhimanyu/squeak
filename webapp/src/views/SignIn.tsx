import type { AuthState } from "../auth/auth.js";
import type { Provider } from "../auth/session.js";

export interface SignInProps {
  state: AuthState;
  onSignIn: (provider: Provider) => void;
  onRetry: () => void;
}

const PROVIDERS: { id: Provider; label: string }[] = [
  { id: "zoho", label: "Continue with Zoho" },
  { id: "google", label: "Continue with Google" },
  { id: "email", label: "Continue with email" },
];

const MailIcon = () => (
  <svg
    class="icon"
    viewBox="0 0 24 24"
    width="22"
    height="22"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    aria-hidden="true"
  >
    <rect x="3" y="5" width="18" height="14" rx="2.5" />
    <path d="m3.5 7 8.5 6 8.5-6" />
  </svg>
);

export function SignIn({ state, onSignIn, onRetry }: SignInProps) {
  return (
    <main class="signin">
      <section class="signin-story" aria-labelledby="signin-title">
        <a class="brand-wordmark" href="#/ponds" aria-label="Squeak">
          <img src="brand/squeak-duck-full-color.svg" alt="" width="36" height="32" />
          <span>Squeak</span>
        </a>
        <div class="signin-intro">
          <span class="eyebrow">A little distance. Still in the loop.</span>
          <h1 id="signin-title">
            Your agents.
            <br />
            In view.
          </h1>
          <p class="blurb">
            A calm place to follow your Ponds: the people and coding agents working with you, and what needs you.
          </p>
        </div>
        <div class="signin-note">
          <span class="note-line" />
          Step away from the desk.
          <br />
          Keep a hand in the work.
        </div>
      </section>
      <section class="signin-panel" aria-labelledby="signin-heading">
        <div class="signin-form">
          <img class="signin-duck" src="brand/squeak-duck-full-color.svg" alt="" width="48" height="44" />
          <h2 id="signin-heading">Welcome to Squeak</h2>
          <p class="signin-caption">Sign in to find your people and your Ponds.</p>
          {state.status === "failed" ? (
            <div class="failure" role="alert">
              <p>{state.message}</p>
              <button type="button" class="button" onClick={onRetry}>
                Try again
              </button>
            </div>
          ) : state.status === "checking" ? (
            <p class="quiet" role="status">
              Signing you in…
            </p>
          ) : (
            <>
              {state.status === "signed-out" && state.notice ? (
                <p class="quiet" role="status">
                  {state.notice}
                </p>
              ) : null}
              <div class="buttons">
                {PROVIDERS.map((p) => (
                  <button type="button" class="button provider" key={p.id} onClick={() => onSignIn(p.id)}>
                    {p.id === "email" ? <MailIcon /> : <span class={`provider-mark ${p.id}`} aria-hidden="true" />}
                    {p.label}
                  </button>
                ))}
              </div>
            </>
          )}
          <p class="signin-footnote">Your work, wherever you are.</p>
        </div>
      </section>
    </main>
  );
}
