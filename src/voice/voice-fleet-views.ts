// What the voice reads off the fleet (05.12): the chats that can take a message by phone, a chat's brief for a spoken
// question, workspace names for favourites. Reads the snapshot and the replier; changes nothing.
import { canTakeMessageNow } from "../fleet/fleet-controller.js";
import { readActivity } from "../fleet/activity.js";
import { BackgroundWorkReader } from "../fleet/background-work.js";
import { cardLabel } from "../fleet/radar.js";
import { FleetReplyRouter, replyTargetFor } from "../fleet/reply-router.js";
import { type MemoTarget } from "./memo-inbox.js";
import { type ChatBriefInputs } from "./chat-brief.js";
import { workspaceKeyOf } from "./favorites.js";
import { cutAtWord, speakable, spokenChat, spokenChats, spokenWorkspace } from "./spoken-labels.js";
import type { FleetMonitor } from "../fleet/fleet-monitor.js";

export interface VoiceFleetViewsDeps {
  monitor: () => FleetMonitor;
  router: () => FleetReplyRouter;
  backgroundWork: BackgroundWorkReader;
}

export class VoiceFleetViews {
  constructor(private readonly deps: VoiceFleetViewsDeps) {}

  private get monitor(): FleetMonitor {
    return this.deps.monitor();
  }

  private get router(): FleetReplyRouter {
    return this.deps.router();
  }

  private get backgroundWork(): BackgroundWorkReader {
    return this.deps.backgroundWork;
  }

  /** What a call may read about one chat: its state, steps, last message, changes and background work. */
  chatBriefInputs(target: string, label: string): ChatBriefInputs | null {
    const session = this.monitor.snapshot.sessions.find((s) => replyTargetFor(s) === target);
    if (!session) return null;
    const nowMs = Date.now();
    const safely = <T>(read: () => T, fallback: T): T => {
      try {
        return read();
      } catch {
        return fallback;
      }
    };
    return {
      session,
      label,
      nowMs,
      lastTurnText: safely(() => this.router.lastTurnText(target), null),
      history: safely(() => this.router.transcript(target, 8).messages, []),
      activity: session.transcriptPath
        ? safely(() => readActivity(session.agent, session.transcriptPath!), null)
        : null,
      background: session.transcriptPath
        ? safely(() => this.backgroundWork.read(session.transcriptPath!, nowMs), [])
        : [],
    };
  }

  /** The chats that can take a message right now, those waiting on you first, then the newest. */
  memoTargets(): MemoTarget[] {
    const snapshot = this.monitor.snapshot;
    const needing = new Set(snapshot.attention.map((item) => item.session.key));
    const ordered = snapshot.active
      .filter((session) => !session.retired && canTakeMessageNow(session, this.router))
      .sort(
        (a, b) =>
          Number(needing.has(b.key)) - Number(needing.has(a.key)) ||
          Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt),
      );
    const spoken = spokenChats(ordered, workspaceKeyOf);
    // A workspace is said as its repo; the branch is added only where two workspaces in the list share that repo.
    const keysByRepo = new Map<string, Set<string | null>>();
    for (const session of ordered) {
      const repo = spokenWorkspace(session, false).toLowerCase();
      keysByRepo.set(repo, (keysByRepo.get(repo) ?? new Set<string | null>()).add(workspaceKeyOf(session)));
    }
    const sharesRepo = (session: (typeof ordered)[number]): boolean =>
      (keysByRepo.get(spokenWorkspace(session, false).toLowerCase())?.size ?? 0) > 1;
    return ordered.map((session) => ({
      target: replyTargetFor(session),
      label: spoken.get(session.key) ?? spokenChat(session),
      workspace: workspaceKeyOf(session),
      workspaceLabel: spokenWorkspace(session, sharesRepo(session)),
      waiting: needing.has(session.key),
    }));
  }

  /** A favourite's spoken name: its live workspace, else the stored label made speakable (no "…"). */
  spokenFavoriteLabel(fav: { workspace: string; label: string }): string {
    const session = this.monitor.snapshot.sessions
      .filter((s) => workspaceKeyOf(s) === fav.workspace)
      .sort((a, b) => Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt))[0];
    return session ? spokenWorkspace(session) : cutAtWord(speakable(fav.label), 50) || "a workspace";
  }

  /** A workspace's current spoken name, from its newest live session; null when none is known. */
  workspaceLabel(key: string): string | null {
    const session = this.monitor.snapshot.sessions
      .filter((s) => workspaceKeyOf(s) === key)
      .sort((a, b) => Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt))[0];
    return session ? cardLabel(session) : null;
  }

  /** Workspaces a favourite can be set on: distinct, live, newest first. */
  voiceWorkspaces(): Array<{ key: string; label: string }> {
    const seen = new Set<string>();
    const out: Array<{ key: string; label: string }> = [];
    const sessions = [...this.monitor.snapshot.sessions].sort(
      (a, b) => Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt),
    );
    for (const session of sessions) {
      const key = workspaceKeyOf(session);
      if (!key || seen.has(key) || session.retired || session.workspaceRetired) continue;
      seen.add(key);
      out.push({ key, label: cardLabel(session) });
      if (out.length >= 40) break;
    }
    return out;
  }
}
