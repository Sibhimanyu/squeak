// Asks the Duck that started a new Stream whether its setup commands may run, under that Duck's approvals.
// It decides nothing itself and runs nothing; the commands come from a shared repository file and are untrusted.
import { logger } from "../utils/logger.js";
import type { RequestKind, Resolution, SessionRow } from "./types.js";
import type { NativeStore } from "./store.js";
import type { RememberedSetups } from "./remembered-setups.js";
import type { SetupApprover } from "./workspaces.js";

export interface SetupApproverDeps {
  store: Pick<NativeStore, "listSessions">;
  /** Raises one approval request in a chat and resolves with the answer (`SessionHost.requestApproval`). */
  request: (sessionId: string, kind: RequestKind, payload: unknown) => Promise<Resolution>;
  /** The one Room line a refusal leaves, as the Duck's own post (`Room.agentPost`). */
  announce: (duck: SessionRow, text: string) => void;
  /** Approved repo-file command lists, per Pond; absent remembers nothing. */
  remembered?: Pick<RememberedSetups, "has" | "add">;
  /** The Duck's name as the Room shows it. */
  nameOf: (duck: SessionRow) => string;
}

/** The Room line for a declined setup: plain words, no commands, no internal terms (`RoomVoice.check`). */
export function skippedSetupLine(name: string): string {
  return `${name} skipped the setup commands for its new working copy`;
}

export function streamSetupApprover(deps: SetupApproverDeps): SetupApprover {
  return async (ws, commands, origin) => {
    // The Duck that started the Stream is the first chat in it. A Stream a person made has none: nobody to ask.
    const duck = deps.store
      .listSessions()
      .filter((s) => s.workspaceId === ws.id && !s.archivedAt)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
    if (!duck) return "no-duck";
    // Commands from a shared repository file need a PERSON's answer: skip-approvals and a Codex "never ask" policy do
    // not cover them (this reads only the chat's mode, and the request below goes to the person, not to the agent), and
    // chat allow-rules are not consulted. Only a list this person approved before in this Pond (identical, same order)
    // runs unasked. The Mac's own script and `conductor.json` follow the Duck's mode.
    const repoCommands = origin.repoCommands;
    const known = repoCommands.length > 0 && !!deps.remembered?.has(ws.projectId, repoCommands);
    if (duck.permissionMode === "bypassPermissions" && (repoCommands.length === 0 || known)) return "allowed";
    if (known && repoCommands.length === commands.length) return "allowed";
    const answer = await deps.request(duck.id, "command", {
      command: commands.join("\n"),
      commands,
      cwd: ws.path,
      reason: "Set up the new Stream",
      method: "squeak/stream-setup",
    });
    if (answer.decision === "allow") {
      if (repoCommands.length > 0) deps.remembered?.add(ws.projectId, repoCommands);
      return "allowed";
    }
    try {
      deps.announce(duck, skippedSetupLine(deps.nameOf(duck)));
    } catch (error) {
      logger.warn("[squeak host] setup refusal line not posted", { error: String(error) });
    }
    return "refused";
  };
}
