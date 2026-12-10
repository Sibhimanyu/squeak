/** A failure with a plain sentence and the fix. Printed as two lines; exit code 1. */
export class CliError extends Error {
  constructor(
    message: string,
    readonly fix?: string,
    readonly code: string = "error",
    /** Print the Guide under the error (not signed in, no hello yet). */
    readonly guide = false,
  ) {
    super(message);
  }
}
