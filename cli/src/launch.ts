import type { LaunchJob } from "./context.js";

/** What the backend sends a watching device for one Task (cli/docs/api.md, GET /cli/devices/:id/launches). */
export interface LaunchReq {
  id: string;
  pond: { id: string; name: string; remote: string };
  task: number;
  harness: string;
  duck?: { id: string; name: string };
  session?: string;
}

export const LAUNCH_HARNESSES = ["claude-code", "codex"];

/**
 * The ONE prompt a launched session gets (ADR 0004): it names the Pond and points at the inbox, nothing else. The Task
 * travels through the Pond, never through this text. A Pond name is a Member's free text, so it is used only when it is one
 * plain word; anything else falls back to the repository's own name, which cannot hold a sentence.
 */
export function launchPrompt(pondName: string, remote: string): string {
  const name = /^[\p{L}\p{N}._/-]{1,40}$/u.test(pondName) ? pondName : remote;
  return `You're a Duck in Pond ${name}. Run \`squeak inbox\` and do what it says.`;
}

/** The harness command for a launch, in the harness's normal permission mode (no auto or bypass flags). */
export function launchJob(l: LaunchReq, harness: string, cwd: string, headless: boolean): LaunchJob {
  const prompt = launchPrompt(l.pond.name, l.pond.remote);
  const resume = l.session;
  if (harness === "codex") {
    const args = headless
      ? ["exec", ...(resume ? ["resume", resume] : []), prompt]
      : [...(resume ? ["resume", resume] : []), prompt];
    return { cmd: "codex", args, cwd };
  }
  const args = headless
    ? ["-p", prompt, ...(resume ? ["--resume", resume] : [])]
    : [...(resume ? ["--resume", resume] : []), prompt];
  return { cmd: "claude", args, cwd };
}
