// Asks the Duck that started a new Stream whether its setup commands may run, under that Duck's approvals.
// It decides nothing itself and runs nothing; the commands come from a shared repository file and are untrusted.
import { logger } from "../utils/logger.js";
import type { RequestKind, Resolution, SessionRow } from "./types.js";
import type { NativeStore } from "./store.js";
import type { SetupApprover } from "./workspaces.js";

export interface SetupApproverDeps {
  store: Pick<NativeStore, "listSessions">;
  /** Raises one approval request in a chat and resolves with the answer (`SessionHost.requestApproval`). */
  request: (sessionId: string, kind: RequestKind, payload: unknown) => Promise<Resolution>;
  /** The one Room line a refusal leaves, as the Duck's own post (`Room.agentPost`). */
  announce: (duck: SessionRow, text: string) => void;
  /** The Duck's name as the Room shows it. */
  nameOf: (duck: SessionRow) => string;
}

/** The Room line for a refused setup: plain words, no commands, no internal terms (`RoomVoice.check`). */
export function refusedSetupLine(name: string): string {
  return `${name} was not allowed to set up its new working copy, so it starts without the setup`;
}

export function streamSetupApprover(deps: SetupApproverDeps): SetupApprover {
  return async (ws, commands, origin) => {
    // The Duck that started the Stream is the first chat in it. A Stream a person made has none: nobody to ask.
    const duck = deps.store
      .listSessions()
      .filter((s) => s.workspaceId === ws.id && !s.archivedAt)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
    if (!duck) return "no-duck";
    // Skip-approvals covers the person's own script, never commands that came from a shared repository file. Chat
    // allow-rules are not consulted either. An "allow for session" answer is keyed to this exact command text
    // (`bash-exact` on `command`), so it never carries over to other commands.
    if (duck.permissionMode === "bypassPermissions" && !origin.repoFile) return "allowed";
    const answer = await deps.request(duck.id, "command", {
      command: commands.join("\n"),
      commands,
      cwd: ws.path,
      reason: "Set up the new Stream",
      method: "squeak/stream-setup",
    });
    if (answer.decision === "allow") return "allowed";
    try {
      deps.announce(duck, refusedSetupLine(deps.nameOf(duck)));
    } catch (error) {
      logger.warn("[squeak host] setup refusal line not posted", { error: String(error) });
    }
    return "refused";
  };
}
