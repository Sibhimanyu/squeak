// What a phone command handler may use of the bridge. The handlers in this folder were methods of `RemoteBridge`; they
// keep their bodies and their `this`, typed as this interface, so each member below is the bridge's own (not a copy).
// Must stay the smallest surface the handlers read: a new need is a new line here, which review can see.
import type { AccountRelay } from "../../cloud/account.js";
import type { PhoneAttachments } from "../../fleet/phone-attachments.js";
import type { AnswerRateLimit } from "../../fleet/answer-command.js";
import type { TranscriptResult } from "../../fleet/transcript.js";
import type { FleetSession } from "../../fleet/types.js";
import type { FrontTabs } from "../../fleet/window-tabs.js";
import type { PhonePond } from "../../fleet/native-phone.js";
import type { FlockReduction } from "../flock-thread.js";
import type { PhoneWorkspace } from "../phone-view.js";
import type { SubagentFeedPublisher } from "../subagent-feed.js";
import type { RemoteConfig } from "../remote-types.js";
import type { RemoteActivity, RemoteBridgeDependencies } from "../remote-deps.js";

export interface PhoneHost {
  readonly deps: RemoteBridgeDependencies;
  readonly now: () => number;
  config: RemoteConfig | null;
  log(device: string, outcome: RemoteActivity["outcome"], detail: string): void;
  /** Publish the view soon (a change just happened). */
  nudgePublish(delayMs: number): void;
  channel(config: RemoteConfig, kind: string, id?: string): string;
  sealForPhone(config: RemoteConfig, value: unknown): string;
  nextSeq(): number;
  phoneCaps: string[];
  phoneOpen(): boolean;
  presenceWatching: string | null;

  // Which chats the phone may act on, and how each is named.
  shownSession(sessionId: string): FleetSession | null;
  phoneShows(sessionId: string): boolean;
  watchableSession(key: string): { session: FleetSession; active: boolean } | null;
  namesSession(session: FleetSession, sessionId: string): boolean;
  handleOf(session: FleetSession): string | null;
  historyReader(
    session: FleetSession,
  ): ((limit: number, before?: number | null) => Pick<TranscriptResult, "messages" | "nextBefore">) | null;
  tabsForPhone(tabs: FrontTabs): FrontTabs;
  phoneWorkspaces(): PhoneWorkspace[];

  // Ponds.
  pondsCache: { at: number; value: PhonePond[] | null };
  pondOf(session: FleetSession): PhonePond | null;
  refreshPonds(): Promise<void>;
  roomOut: { pond: string; readAt: number; last: string } | null;
  flockOut: { pond: string; thread: string; reduced: FlockReduction; readAt: number; last: string } | null;

  // Per-device limits and in-flight work.
  readonly lastStartAt: Map<string, number>;
  readonly answerLimit: AnswerRateLimit;
  readonly attachments: PhoneAttachments;
  readonly attachTimes: Map<string, number[]>;
  readonly historyBusy: Set<string>;
  readonly mediaBusy: Set<string>;
  readonly mediaUploads: Map<string, { media: Record<string, unknown>; expiresAt: number }>;
  readonly sampleBusy: Set<string>;
  readonly sampleAt: Map<string, number>;
  rememberMedia(docs: string[], expiresAt: number): void;
  readonly subagentFeed: SubagentFeedPublisher | null;

  // Web accounts.
  accountRelay(): AccountRelay | null;
  linkTicket(
    config: RemoteConfig,
    relay: AccountRelay,
    ticket: string,
  ): Promise<{ ok: true; email: string } | { ok: false; reason: string; log: string }>;
  unlinkAccount(): Promise<{ ok: true } | { ok: false; reason: string }>;
}
