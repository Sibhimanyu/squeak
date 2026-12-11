#!/usr/bin/env node
import { copyToClipboard, defaultCtx } from "./context.js";
import { run } from "./run.js";

const ctx = defaultCtx();
const abort = new AbortController();
process.on("SIGINT", () => abort.abort());
process.on("SIGTERM", () => abort.abort());

const { stdout, exitCode } = await run(process.argv.slice(2), {
  ...ctx,
  selfUpdate: true,
  copy: copyToClipboard,
  signal: abort.signal,
});
(exitCode === 0 ? process.stdout : process.stderr).write(stdout);
// Exit at once: a pending timer or socket must never keep an agent's command hanging.
process.exit(exitCode);
