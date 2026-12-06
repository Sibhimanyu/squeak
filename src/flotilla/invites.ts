import path from "node:path";

import { AnnouncedInvites, buildPeople, owedLines, type PeopleView } from "./pond-people.js";
import type { PondRegistry } from "./pond-registry.js";
import { isGrantableRole } from "./pond-standing.js";
import {
  InviteRefused,
  type Invitation,
  type InviteRecord,
  type InviteResult,
  type PondInvites,
} from "./invites-port.js";
import type { LocalPond, PondSummary, PondView } from "./service.js";
import { FlotillaError, type MemberDoc, type Role, type RippleKind } from "./types.js";

// Invites: the owner's invites (create, resend, withdraw, again, People, the Room's join/decline lines) and the invited
// person's side (the invitations for this Mac's account, Join, Decline, the Connecting rows), all drawn from the relay's
// invite record. Split out of FlotillaService (05.10): the bodies are the ones that lived there; what they reached
// into `this` for is the `InvitesHost` below. FlotillaService keeps every public name and delegates.

/** Most addresses in one send (the relay refuses more). */
const MAX_EMAILS_PER_SEND = 10;
/** How often an invited person's Mac asks the relay for its invitations. */
export const INVITATIONS_TTL_MS = 10_000;
const TERMINAL: readonly string[] = ["removed", "denied", "revoked", "expired"];

/** What Invites asks of the service that owns the rest of the Pond: nothing it can compute from the relay's record itself. */
export interface InvitesHost {
  /** The relay's invite port, if this Mac has one. */
  port(): PondInvites | null | undefined;
  supportDir: string;
  now(): number;
  /** The "changed" event for a pond ("" for no one pond). */
  changed(pondId: string): void;
  registry: PondRegistry;
  activePond(pondId: string): LocalPond;
  /** Throws unless this person may invite (an Owner). */
  allowInvite(pond: LocalPond): void;
  isOwner(pond: LocalPond): boolean;
  view(pondId: string): Promise<PondView>;
  members(pond: LocalPond): Promise<Map<string, MemberDoc>>;
  /** PondEnding's share: publish a local Pond and make it exist at the relay (idempotent). */
  share(pondId: string): Promise<void>;
  setThreadPrivate(pondId: string, threadId: string, value: boolean): Promise<unknown>;
  save(): void;
  ripple(pondId: string, text: string, onBehalf?: { id: string; name: string }, kind?: RippleKind): Promise<string>;
  forgetPond(pondId: string): void;
  /** Ask for this device's Pond when something joined is waiting (once, and at most every INVITATIONS_TTL_MS unless `fresh`). */
  syncAccountPondsIfDue(fresh: boolean): void;
  indexAccounts(
    pond: LocalPond,
    add: string[],
    remove: string[],
    invited: Record<string, "member" | "viewer">,
  ): Promise<void>;
  summary(pond: LocalPond, members: number, threads: number, needsYou: number): PondSummary;
}

export class Invites {
  constructor(private readonly host: InvitesHost) {}

  /**
   * The owner's first invite: a local pond is published, and every Duck already shared in it becomes Private, so
   * sharing never reveals old chats by surprise (making one visible again is one click: `setThreadPrivate`). Ducks
   * shared after this are visible. A pond that already has other members is past its first invite.
   */
  async prepareFirstInvite(pondId: string): Promise<void> {
    const pond = this.host.activePond(pondId);
    this.host.allowInvite(pond);
    // Sharing is PondEnding's: publish, then make the Pond exist at the relay; idempotent, so every invite re-checks it.
    await this.host.share(pond.id);
    if (pond.invited) return;
    const members = await this.host.members(pond).catch(() => null);
    if (!members) return; // unreadable now: ask again at the next invite rather than guess
    if (members.size <= 1) {
      for (const [threadId, local] of Object.entries(pond.threads)) {
        if (!local.private) await this.host.setThreadPrivate(pond.id, threadId, true).catch(() => undefined);
      }
    }
    pond.invited = true;
    pond.invitedAt = this.host.now();
    this.host.save();
  }

  // ---- people and invitations (#126): the relay's invite record is the only source of truth ----

  /** Pending invites per Pond as the relay last said (every read of the record refreshes it): what "Shared" is decided from without a relay call. */
  private readonly pending = new Map<string, number>();

  /**
   * Invites waiting on an answer. Before the record was read (after a start) a Pond that was ever invited counts as having
   * one, so it never reads "On your devices" while someone may be about to join; the owner's next pass settles it.
   */
  pendingCount(pond: LocalPond): number {
    return this.pending.get(pond.id) ?? (pond.invited ? 1 : 0);
  }

  private notePending(pondId: string, invites: InviteRecord[]): void {
    this.pending.set(pondId, invites.filter((i) => i.state === "pending").length);
  }

  private announcedInvites?: AnnouncedInvites;
  told(): AnnouncedInvites {
    return (this.announcedInvites ??= new AnnouncedInvites(path.join(this.host.supportDir, "flotilla")));
  }
  /** The relay's invite port, or the sentence that says what is missing. */
  private invitePort(): PondInvites {
    const port = this.host.port();
    if (!port) throw new FlotillaError("Invites need Squeak's cloud. Sign in to Squeak, then try again.", 503);
    return port;
  }
  /** A refusal from the relay keeps its plain sentence and status. */
  async viaRelay<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof InviteRefused) throw new FlotillaError(error.message, error.status);
      throw error;
    }
  }

  /**
   * Invites by email, one record each at the relay. A local Pond is published first (quietly, with its earlier Ducks Private).
   * An address the relay refuses (already in, already invited, Pond full) comes back with its sentence and the rest go out.
   */
  async inviteEmails(pondId: string, emails: string[], role: Role): Promise<{ results: InviteResult[] }> {
    const pond = this.host.activePond(pondId);
    this.host.allowInvite(pond);
    if (!isGrantableRole(role)) throw new FlotillaError("An invite is for a member or a viewer.");
    if (emails.length < 1 || emails.length > MAX_EMAILS_PER_SEND)
      throw new FlotillaError(`Invite between 1 and ${MAX_EMAILS_PER_SEND} people at a time.`);
    const port = this.invitePort();
    await this.prepareFirstInvite(pondId);
    const results = await this.viaRelay(() => port.create(pond.id, { emails, role }));
    const sent = results.filter((r) => r.ok).length;
    if (sent > 0) this.pending.set(pond.id, (this.pending.get(pond.id) ?? 0) + sent);
    this.host.changed(pond.id);
    return { results };
  }

  /**
   * Who is in a Pond and every invite as the relay holds it. A Pond nobody has been invited to has no invites to read. Reading
   * the invites also puts the Room line a join or a decline is owed (once each).
   */
  async people(pondId: string): Promise<PeopleView> {
    const pond = this.host.activePond(pondId);
    const view = await this.host.view(pondId);
    let invites: InviteRecord[] = [];
    if (this.host.isOwner(pond) && !pond.local && this.host.port()) {
      invites = await this.viaRelay(() => this.host.port()!.list(pond.id));
      this.notePending(pond.id, invites);
      await this.tellInvites(pond, invites);
    }
    return buildPeople(view.members, invites);
  }

  async resendInvite(pondId: string, inviteId: string): Promise<{ invite: InviteRecord; mailed: boolean }> {
    const pond = this.host.activePond(pondId);
    this.host.allowInvite(pond);
    return this.viaRelay(() => this.invitePort().resend(pond.id, inviteId));
  }

  async withdrawInvite(pondId: string, inviteId: string): Promise<{ invite: InviteRecord }> {
    const pond = this.host.activePond(pondId);
    this.host.allowInvite(pond);
    const invite = await this.viaRelay(() => this.invitePort().withdraw(pond.id, inviteId));
    this.pending.set(pond.id, Math.max(0, (this.pending.get(pond.id) ?? 1) - 1));
    this.host.changed(pond.id);
    return { invite };
  }

  async inviteAgain(pondId: string, inviteId: string, role?: Role): Promise<{ invite: InviteRecord; mailed: boolean }> {
    const pond = this.host.activePond(pondId);
    this.host.allowInvite(pond);
    if (role !== undefined && !isGrantableRole(role)) throw new FlotillaError("An invite is for a member or a viewer.");
    const made = await this.viaRelay(() => this.invitePort().again(pond.id, inviteId, role));
    this.pending.set(pond.id, (this.pending.get(pond.id) ?? 0) + 1);
    this.host.changed(pond.id);
    return made;
  }

  /** The Room says each join and each decline once (never a withdrawal or an expiry), in the words of the person it is about. */
  async tellInvites(pond: LocalPond, invites: InviteRecord[]): Promise<void> {
    const told = this.told();
    for (const line of owedLines(invites, told.of(pond.id))) {
      await this.host.ripple(pond.id, line.text, line.who, line.kind);
      told.mark(pond.id, line.inviteId, line.state);
    }
  }

  /** The Owner's own pass over the record (the relay wakes it on every change), so the Room lines come without a sheet open. */
  async syncInvites(pond: LocalPond): Promise<InviteRecord[]> {
    if (!this.host.isOwner(pond) || pond.local || !this.host.port()) return [];
    const invites = await this.host.port()!.list(pond.id);
    const before = this.pending.get(pond.id);
    this.notePending(pond.id, invites);
    if (before !== this.pending.get(pond.id)) this.host.changed(pond.id);
    await this.tellInvites(pond, invites);
    await this.openToJoined(pond, invites);
    return invites;
  }

  // ---- the invited person's side (#127): the relay's record of the invitations for this Mac's account ----

  private myInvitations: { at: number; list: Invitation[]; stale: boolean } | null = null;

  /**
   * The invitations for this Mac's account, as the relay holds them: the ones to answer (`pending`) and the ones joined whose
   * Pond the Owner's Mac has not opened to this account yet (`joined`, drawn as Connecting). Read at most every ten seconds,
   * again at once on a notice or an action's answer; when the cloud cannot be read the last good list stays and `stale` is
   * true, so the surface says so ("Couldn't refresh") instead of showing an old list as if it were new. A Pond already here
   * is no invitation.
   */
  async invitations(fresh = false): Promise<Invitation[]> {
    return (await this.invitationsRead(fresh)).invitations;
  }

  async invitationsRead(fresh = false): Promise<{ invitations: Invitation[]; stale: boolean }> {
    const port = this.host.port();
    if (!port?.mine) return { invitations: [], stale: false };
    if (fresh || !this.myInvitations || this.host.now() - this.myInvitations.at >= INVITATIONS_TTL_MS) {
      try {
        this.myInvitations = { at: this.host.now(), list: await port.mine(), stale: false };
      } catch {
        // Signed out, or the cloud did not answer: keep the last good list and say it is old.
        this.myInvitations = { at: this.host.now(), list: this.myInvitations?.list ?? [], stale: true };
      }
    }
    const open = this.myInvitations.list.filter((i) => !this.holds(i.pondId));
    // Joined and waiting for the Owner's Mac: ask for this device as soon as the Pond is listed for the account. The relay stops
    // listing the invitation the moment it is, so what was seen joined is remembered until the Pond is here.
    for (const i of open) if (i.state === "joined") this.expecting.set(i.pondId, i);
    for (const id of [...this.expecting.keys()]) if (this.holds(id)) this.expecting.delete(id);
    if (this.expecting.size > 0) this.host.syncAccountPondsIfDue(fresh);
    return { invitations: open, stale: this.myInvitations.stale };
  }

  /** The relay told this account's stream that an invitation changed (accounts/<userId>/invites): read them again. */
  invitationsChanged(): void {
    void this.invitations(true)
      .then(() => this.host.changed(""))
      .catch(() => undefined);
  }

  /** The cache learns from an action's answer: the fresh view replaces the row, and a row that is no longer open goes. */
  private learn(view: Invitation): void {
    const list = this.myInvitations?.list ?? [];
    const open = view.state === "pending" || view.state === "joined";
    const rest = list.filter((i) => i.id !== view.id);
    this.myInvitations = {
      at: this.host.now(),
      list: open ? [view, ...rest] : rest,
      stale: this.myInvitations?.stale ?? false,
    };
  }

  /** This device holds the Pond as one it is in or waiting for; a removed, denied or expired entry is only a note of what was. */
  private holds(pondId: string): boolean {
    const pond = this.host.registry.get(pondId);
    return !!pond && !TERMINAL.includes(pond.status);
  }

  /** Ponds this account joined in the cloud that this Mac has not been let into yet. */
  private readonly expecting = new Map<string, Invitation>();

  /**
   * Join, idempotent at the relay: the person is a Member in the cloud at once (already joined, or already a Member, is the same
   * success); the Pond shows as Connecting until the Owner's Mac lets this device in. The cache and the Connecting row come from
   * the relay's answer. A refusal (withdrawn, expired, another address) keeps its sentence and the relay's fresh view, and the
   * row is redrawn or dropped from that view.
   */
  async joinInvitation(inviteId: string): Promise<{ pondId: string; invitation: Invitation }> {
    const accept = this.host.port()?.accept;
    if (!accept) throw new FlotillaError("Invitations need Squeak's cloud. Sign in to Squeak, then try again.", 503);
    const known = this.myInvitations?.list.find((i) => i.id === inviteId);
    let answer;
    try {
      answer = await accept.call(this.host.port(), inviteId);
    } catch (error) {
      throw this.refused(error);
    }
    const { pondId, invitation } = answer;
    // Coming back (docs/spec.md "Coming back"): what this device kept of the earlier stay (a removed Pond's note, the day's
    // "do not ask to be added back" after a leave) must not stand in the way of the new invitation.
    const stale = this.host.registry.get(pondId);
    if (stale && TERMINAL.includes(stale.status)) this.host.forgetPond(pondId);
    this.host.registry.unskipLeft(pondId);
    const joined: Invitation = { ...(known ?? invitation), ...invitation, state: "joined", youAreMember: true };
    this.expecting.set(pondId, joined);
    this.learn(joined);
    this.host.changed(pondId);
    return { pondId, invitation: joined };
  }

  /** Decline: the relay settles the invite and answers it; the row goes from the answer. */
  async declineInvitation(inviteId: string): Promise<{ invitation: Invitation }> {
    const decline = this.host.port()?.decline;
    if (!decline) throw new FlotillaError("Invitations need Squeak's cloud. Sign in to Squeak, then try again.", 503);
    let invitation;
    try {
      invitation = await decline.call(this.host.port(), inviteId);
    } catch (error) {
      throw this.refused(error);
    }
    this.learn(invitation);
    this.host.changed("");
    return { invitation };
  }

  /** A refusal of Join or Decline: its sentence and status, and the relay's fresh view, which also updates what is shown. */
  private refused(error: unknown): unknown {
    if (!(error instanceof InviteRefused)) return error;
    if (error.invitation) {
      this.learn(error.invitation);
      this.host.changed("");
    }
    return new FlotillaError(error.message, error.status, error.invitation ? { invitation: error.invitation } : {});
  }

  /** The rows of Ponds joined in the cloud that this Mac has not been let into yet, from the last read of the relay's record. */
  connectingRows(): PondSummary[] {
    return [...this.expecting.values()]
      .filter((i) => !this.holds(i.pondId))
      .map((i) =>
        this.host.summary(
          {
            id: i.pondId,
            name: i.pondName,
            ownerName: i.inviter,
            status: "pending",
            role: i.role,
            ownerKey: "",
            location: null,
            deviceJoin: true,
            keys: {},
            current: 0,
            threads: {},
            nonces: {},
          } as LocalPond,
          0,
          0,
          0,
        ),
      );
  }

  /** Accounts that joined in the cloud and are not yet Members here: invite id to the record, per Pond, from the last pass. */
  readonly joining = new Map<string, Map<string, InviteRecord>>();
  private readonly indexedJoined = new Set<string>();

  /**
   * A person who joined in the cloud has a membership there and nothing here yet. The Pond is listed under their account (with
   * the invited role), so their devices can ask in; the request is then turned into a Member document by `adoptDeviceRequests`.
   * An invite already made into a Member is never made again (a person removed later stays out until invited again).
   */
  private async openToJoined(pond: LocalPond, invites: InviteRecord[]): Promise<void> {
    if ((pond.location as { provider?: string } | null)?.provider !== "catalyst") return;
    const told = this.told();
    const members = await this.host.members(pond);
    const inMembers = new Set([...members.values()].map((m) => m.accountId).filter((a): a is string => !!a));
    const waiting = new Map<string, InviteRecord>();
    for (const i of invites) {
      if (i.state !== "joined" || !i.userId || inMembers.has(i.userId) || told.admitted(pond.id, i.id)) continue;
      waiting.set(i.id, i);
    }
    this.joining.set(pond.id, waiting);
    const fresh = [...waiting.values()].filter((i) => !this.indexedJoined.has(`${pond.id}/${i.id}`));
    if (fresh.length === 0) return;
    await this.host.indexAccounts(
      pond,
      fresh.map((i) => i.userId!),
      [],
      Object.fromEntries(fresh.map((i) => [i.userId!, i.role])),
    );
    for (const i of fresh) this.indexedJoined.add(`${pond.id}/${i.id}`);
  }

  /** The Pond is forgotten here: an invitation read before this must not bring it back as Connecting. */
  forget(pondId: string): void {
    this.expecting.delete(pondId);
    this.pending.delete(pondId);
    if (this.myInvitations)
      this.myInvitations = { ...this.myInvitations, list: this.myInvitations.list.filter((i) => i.pondId !== pondId) };
  }
}
