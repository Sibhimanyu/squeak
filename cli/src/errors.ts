/** A failure with a plain sentence and the fix. Printed as two lines; exit code 1. */
export class CliError extends Error {
  constructor(
    message: string,
    readonly fix?: string,
    readonly code: string = "error",
    /** Print the Guide under the error (not signed in, no hello yet). */
    readonly guide = false,
    /** The one command or step to do next; printed as `Next:`. */
    readonly next?: string,
  ) {
    super(message);
  }
}

/** The relay says the stored sign-in is no longer good. `run` starts a fresh sign-in instead of failing. */
export class ExpiredSignIn extends CliError {
  constructor() {
    super("Your sign-in has expired.", "Run `squeak login`.", "not_signed_in", true);
  }
}

/** Squeak's service can't be reached (network, a missing route, a gateway error). Never shows a status number. */
export function serviceUnavailable(): CliError {
  return new CliError(
    "Squeak's sign-in service isn't reachable right now.",
    "Nothing on this machine needs changing.",
    "service_unavailable",
    false,
    "Try again in a few minutes; tell your person Squeak's service is down.",
  );
}

/** The Owner removed this person from the Pond. Not a failure: the agent is told once, exits 0, and the folder forgets the Pond. */
export class RemovedFromPond extends CliError {
  constructor(who: string) {
    super(`${who} Stop working on it for this Pond; tell your person.`, undefined, "removed_from_pond");
  }
}
