// A Pond (issue #137): Room and Ducks tabs, Room first. The Room reads oldest to newest with the newest at the bottom and the
// composer under it; the Ducks tab puts what is working first. What a person may do follows their role: an Owner posts, makes
// Tasks, starts and stops Ducks; a Member posts and replies, and their Task or Duck waits for the Owner; a Viewer reads and is told
// why they cannot write. Things the web does not do are one plain line ending "Open on your Mac", never a dead control.

import { useEffect, useRef, useState } from "preact/hooks";
import type { PondRole, PondSummary } from "../../../src/shared/shapes.js";
import { age } from "../format.js";
import type { KeyValueStore } from "../auth/session.js";
import { AccessPin, AskOwner } from "./ask.js";
import { ChoiceButtons } from "./choices.js";
import { canOf } from "../pond/can.js";
import { RoomCardView } from "./room-card.js";
import { FoldedLine } from "./room-folded.js";
import { TaskMilestones } from "./task-milestones.js";
import { countedNeedsYou, duckGroups, firstName, roomItems, taskLine, type NeedsYouItem } from "../pond/derive.js";
import { mentionParts, mentionTargets } from "../pond/mentions.js";
import { memoryEmptyLine, memoryEntries, memoryLine } from "../pond/memory-format.js";
import { canMakeTask, EARLIER_LINE, roomPostIdOf } from "../pond/room-format.js";
import {
  DELETED_LINE,
  NOT_SENT,
  RETRY,
  SENDING,
  SENT,
  taskFailureLine,
  taskFilesLine,
  taskWords,
  waitingForMac,
} from "../pond/room-copy.js";
import { reactionChips, replyIds, threadSummary } from "../pond/threads.js";
import { browserStore, firstUnreadId, mentionsToNotify, readSeen, startingSeen, writeSeen } from "../pond/unread.js";
import type { Duck } from "../pond/duck-format.js";
import type { RoomPost, RoomTask } from "../pond/room-format.js";
import type { PondSession, SendResult, SessionState } from "../pond/session.js";
import type { Connection } from "../relay/live.js";
import { threadsOn, type PondSignals } from "../relay/room-signals.js";
import type { Route } from "../router.js";
import { connectionLine } from "./Ponds.js";
import { Avatar, Tile, tint, Warning, Working } from "./marks.js";
import { PoweredByFlotilla } from "./PoweredByFlotilla.js";
import { BackBar, Composer, href, OpenOnMac, useSession, useStickToBottom } from "./parts.js";
import { Attachments, JumpToLatest, UnreadDivider } from "./room-parts.js";
import {
  HereNow,
  othersIn,
  TypingLine,
  useMentionNotices,
  useRoomSignals,
  type RoomSignalsState,
} from "./room-signals.js";
import { PostActions, PostWords, Reactions, ThreadLine, ThreadPanel } from "./room-thread.js";

type PondRoute = Extract<Route, { name: "pond" }>;

export const connectingText = (owner: string): string => `Connecting: waiting for ${firstName(owner)}'s Mac`;
export const offlineText = (owner: string): string =>
  `${firstName(owner)}'s Mac is offline. Messages you send now wait and arrive in order when it is back.`;
export const deletedText = (name: string): string => `${name} was deleted.`;
export const OFFLINE_LINE = "Owner's Mac offline";
const ROLE_LABEL: Record<PondRole, string> = { owner: "Owner", member: "Member", viewer: "Viewer" };

interface PendingPost {
  /** The Room post id the message will have once the Owner's Mac applies it: the row keeps this key from sending to landed. */
  postId: string;
  inboxId: string;
  text: string;
  at: number;
  status: "sending" | "sent" | "failed";
  /** 19.9: a reply in this thread (the card or post id); absent for a message in the main Room. */
  replyTo?: string;
}
interface PendingDuck {
  requestId: string;
  text: string;
  status: "waiting";
}

export interface PondScreenProps {
  route: PondRoute;
  pond: PondSummary | undefined;
  /** The Owner deleted this Pond: its name, for "<name> was deleted." */
  deletedName?: string | undefined;
  session: PondSession | null;
  connection: Connection;
  /** Every question waiting on this person, across Ponds: the newest one here is pinned at the top. */
  needsYou?: NeedsYouItem[];
  /** The Pond has been looked at up to its newest change. */
  onSeen: () => void;
  now?: number;
  /** The one-time "Get Squeak for Mac" card after joining on the web; null when there is none to show. */
  macCard?: { href: string; onDismiss: () => void } | null;
  /** Where this browser remembers how far each Room was read (localStorage); null keeps nothing. */
  readStore?: KeyValueStore | null;
  /** 19.10: the Room's live signals (here, typing, read marker); null without a live service. Used only once the documents carry thread fields. */
  signals?: PondSignals | null;
}

export function PondScreen(props: PondScreenProps) {
  const { route, pond, session } = props;
  const state = useSession(session);
  const [pending, setPending] = useState<PendingPost[]>([]);
  const [asked, setAsked] = useState<string[]>([]);
  const [ducks, setDucks] = useState<PendingDuck[]>([]);
  const head = state?.data?.head ?? 0;
  // The thread fields are the daemon's flag: once seen, signals stay on for this Room even if every reply is later deleted.
  const flagged = useRef(false);
  if (threadsOn(state?.data)) flagged.current = true;
  const sig = useRoomSignals(props.signals ?? null, flagged.current, route.tab === "room");
  useEffect(() => {
    if (head > 0) props.onSeen();
    // onSeen is stable per Pond; the head is what changes
  }, [head, pond?.pondId]);
  if (!pond) {
    return (
      <section class="screen" data-screen="pond">
        <BackBar route={route} title="Pond" />
        <p class="empty" data-state={props.deletedName ? "deleted" : undefined}>
          {props.deletedName ? deletedText(props.deletedName) : "This Pond is not in your list."}
        </p>
      </section>
    );
  }
  const now = props.now ?? Date.now();
  const owner = pond.ownerName;
  // One connection state at a time, honest: the Owner's Mac being away outranks Live; Reconnecting… is the live stream's own.
  const line =
    state?.ownerOffline && props.connection !== "reconnecting" ? OFFLINE_LINE : connectionLine(props.connection);
  const sub = `${pond.mine ? "Your Pond" : `${firstName(owner)}'s Pond`} · ${ROLE_LABEL[pond.role]}${line ? ` · ${line}` : ""}`;
  const data = state?.data ?? null;

  return (
    <section class="screen pa" data-screen="pond" data-role={pond.role} style={tint(pond.pondId)}>
      <header class="hd">
        <a class="back mobile-ponds" href={href({ name: "ponds" })} aria-label="All Ponds">
          <svg
            viewBox="0 0 24 24"
            width="20"
            height="20"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            aria-hidden="true"
          >
            <path d="m15 18-6-6 6-6" />
          </svg>
        </a>
        <Tile pond={pond} />
        <div class="titles">
          <h1>{pond.name}</h1>
          <span class="subtitle">{sub}</span>
        </div>
        {data ? <HereNow people={othersIn(data.members, sig.here, accountOf(data.members, state?.selfId))} /> : null}
        {data && data.members.length > 0 ? (
          <a class="flock" href={href({ name: "people", pondId: pond.pondId })} aria-label="People in this Pond">
            {data.members.map((m) => (
              <Avatar key={m.id} name={m.name} small />
            ))}
          </a>
        ) : null}
        <nav class="seg tabs" role="tablist" aria-label="Pond">
          <a role="tab" aria-selected={route.tab === "room"} href={href({ ...route, tab: "room" })}>
            Room
          </a>
          <a role="tab" aria-selected={route.tab === "ducks"} href={href({ ...route, tab: "ducks" })}>
            Ducks
          </a>
          <a role="tab" aria-selected={route.tab === "memory"} href={href({ ...route, tab: "memory" })}>
            Memory
          </a>
        </nav>
      </header>
      {props.macCard ? (
        <aside class="mac-card" data-card="mac">
          <a href={props.macCard.href}>Get Squeak for Mac to run Ducks of your own</a>
          <button type="button" aria-label="Dismiss" onClick={props.macCard.onDismiss}>
            Dismiss
          </button>
        </aside>
      ) : null}
      <Status state={state} owner={owner} onRetry={() => void session?.refresh()} />
      {state?.access === "ready" && data && session ? (
        <NeedsPin items={props.needsYou ?? []} pond={pond} now={now} session={session} />
      ) : null}
      {state?.access === "ready" && data && session ? (
        route.tab === "room" ? (
          <RoomTab
            pond={pond}
            session={session}
            state={state}
            now={now}
            pending={pending}
            setPending={setPending}
            asked={asked}
            setAsked={setAsked}
            readStore={props.readStore === undefined ? browserStore() : props.readStore}
            signals={flagged.current ? (props.signals ?? null) : null}
            sig={sig}
          />
        ) : route.tab === "memory" ? (
          <MemoryTab state={state} now={now} />
        ) : (
          <DucksTab pond={pond} session={session} state={state} now={now} ducks={ducks} setDucks={setDucks} />
        )
      ) : null}
      {pond.shared ? (
        <footer class="pond-foot">
          <PoweredByFlotilla />
        </footer>
      ) : null}
    </section>
  );
}

const accountOf = (members: readonly { id: string; accountId: string | null }[], selfId: string | undefined) =>
  members.find((m) => m.id === selfId)?.accountId ?? null;

/**
 * The question waiting on this person in this Pond, pinned over the Room in the daemon's order: its options as buttons (the
 * recommended one primary) or an Answer link; a `whenever` ask is quieter (a tag, no warning, not counted in "more").
 * A `whenever` ask that is not first sits under the pin as its own quiet card. Others wait in the list.
 */
function NeedsPin({
  items,
  pond,
  now,
  session,
}: {
  items: NeedsYouItem[];
  pond: PondSummary;
  now: number;
  session: PondSession | null;
}) {
  const first = items.find((i) => i.pondId === pond.pondId);
  if (!first) return null;
  const others = items.filter((i) => i.id !== first.id);
  const countedOthers = countedNeedsYou(others);
  const elsewhere = [...new Set(others.filter((i) => i.pondId !== pond.pondId).map((i) => i.pondName))];
  const more =
    countedOthers === 0
      ? ""
      : ` · and ${countedOthers} more waiting${elsewhere.length === 1 && others.every((i) => i.pondId !== pond.pondId) ? ` in ${elsewhere[0]}` : ""}`;
  const quiet = others.filter((i) => i.pondId === pond.pondId && i.urgency === "whenever" && !i.access);
  if (first.access && session) return <AccessPin item={first} session={session} more={more} />;
  return (
    <>
      <PinCard item={first} now={now} session={session} more={more} block="pin" />
      {quiet.map((i) => (
        <PinCard key={i.id} item={i} now={now} session={session} more="" block="pin-quiet" />
      ))}
    </>
  );
}

function PinCard({
  item,
  now,
  session,
  more,
  block,
}: {
  item: NeedsYouItem;
  now: number;
  session: PondSession | null;
  more: string;
  block: "pin" | "pin-quiet";
}) {
  const whenever = item.urgency === "whenever";
  const q = item.question;
  return (
    <aside
      class={`pin${whenever ? " quiet" : ""}`}
      data-block={block}
      data-urgency={item.urgency}
      aria-label="Needs you"
    >
      <span class="duck" style={tint(item.duckId)} aria-hidden="true" />
      <div class="tx">
        <strong>
          {item.title}
          {whenever ? <span class="tag">Whenever</span> : null}
        </strong>
        <small>
          {item.duckName} asks · {age(now, item.at)}
          {more ? <span class="more">{more}</span> : null}
        </small>
        {q && q.options.length > 0 && session ? (
          <ChoiceButtons
            options={q.options}
            recommended={q.recommended}
            variant="inline"
            answer={(answer) =>
              session.command({ kind: "answer", threadId: item.duckId, requestId: item.requestId, answer })
            }
          />
        ) : null}
      </div>
      {whenever ? null : <Warning />}
      {q && q.options.length > 0 && session ? null : (
        <a class="primary answer" href={href({ name: "duck", pondId: item.pondId, duckId: item.duckId })}>
          Answer
        </a>
      )}
    </aside>
  );
}

/** What stands in for the content until there is some: connecting, removed, or unreachable. */
function Status({ state, owner, onRetry }: { state: SessionState | null; owner: string; onRetry: () => void }) {
  if (!state || !state.loaded) return <p class="empty">Loading…</p>;
  if (state.access === "connecting") {
    return (
      <p class="banner connecting" role="status" data-state="connecting">
        {connectingText(owner)}
      </p>
    );
  }
  if (state.access === "removed") {
    return (
      <p class="banner" role="alert" data-state="removed">
        You no longer have access to this Pond.
      </p>
    );
  }
  if (state.access === "failed") {
    return (
      <p class="banner" role="alert" data-state="failed">
        Squeak can't be reached right now.{" "}
        <button type="button" class="link" onClick={onRetry}>
          Try again
        </button>
      </p>
    );
  }
  return state.ownerOffline ? (
    <p class="banner offline" role="status" data-state="offline">
      {offlineText(owner)}
    </p>
  ) : null;
}

function RoomTab(props: {
  pond: PondSummary;
  session: PondSession;
  state: SessionState;
  now: number;
  pending: PendingPost[];
  setPending: (update: (p: PendingPost[]) => PendingPost[]) => void;
  asked: string[];
  setAsked: (update: (a: string[]) => string[]) => void;
  readStore: KeyValueStore | null;
  /** Non-null once the documents carry thread fields (19.10). */
  signals: PondSignals | null;
  sig: RoomSignalsState;
}) {
  const { pond, session, state, now } = props;
  const data = state.data!;
  const self = data.members.find((m) => m.id === state.selfId);
  const [openThread, setOpenThread] = useState<string | null>(null);
  const hidden = replyIds(data);
  // A reply draws in its thread panel, not in the main Room.
  const items = roomItems(data, state.selfId, self?.name ?? "").filter((i) => !hidden.has(i.id));
  const selfIds = [state.selfId, ...(self?.deviceIds ?? [])];
  const landed = new Set(data.posts.map((p) => p.id));
  const waiting = props.pending.filter((p) => !landed.has(p.postId) && !p.replyTo);
  const taskOf = new Map(data.tasks.map((t) => [t.messageId, t]));
  const owner = firstName(pond.ownerName);
  const can = canOf(pond.role, state.selfId, data.policy);
  // The Duck's newest line shows its mark (waiting on you, or working) at the right.
  const latestOf = new Map<string, string>();
  for (const item of items) if (item.kind === "state") latestOf.set(item.duck, item.id);
  const duckState = new Map(data.ducks.flatMap((d) => (d.duckName ? [[d.duckName, d] as const] : [])));
  for (const d of data.ducks) if (!duckState.has(d.title)) duckState.set(d.title, d);
  const duckMark = (d: Duck | undefined) =>
    d?.state === "waiting" && d.waitingFor !== "approval" ? <Warning /> : d?.state === "working" ? <Working /> : null;
  const meta = (item: Extract<ReturnType<typeof roomItems>[number], { kind: "message" }>) => (
    <span class="meta">
      {age(now, item.at)}
      {can.makeTask === true && canMakeTask(item.post) && !taskOf.has(item.id) ? (
        props.asked.includes(item.id) ? (
          <span class="asked"> · Task requested</span>
        ) : (
          <span class="task-act">
            {" · "}
            <button type="button" class="link make-task" onClick={() => void makeTask(item.id)}>
              Make task
            </button>
          </span>
        )
      ) : null}
      {taskOf.has(item.id) ? <span class="asked"> · {taskWordsOf(taskOf.get(item.id)!)}</span> : null}
    </span>
  );
  // 19.5b: reacting, and editing or deleting your own post, are acts the Owner's Mac applies; what lands is drawn from the documents.
  const canReact = can.postRoom === true;
  const toggle = (post: RoomPost, emoji: string, on: boolean): void => void session.react(post.id, emoji, on);
  const actions = (post: RoomPost) => {
    if (!canReact || post.deletedAt) return null;
    const mine = post.author.kind === "person" && post.author.id !== null && selfIds.includes(post.author.id);
    return (
      <PostActions
        post={post}
        mineEmoji={new Set(reactionChips(data, post, selfIds).flatMap((c) => (c.mine ? [c.emoji] : [])))}
        onReact={(emoji, on) => toggle(post, emoji, on)}
        own={
          mine
            ? {
                onEdit: (text) => void session.editPost(post.id, text),
                onDelete: () => void session.deletePost(post.id),
              }
            : undefined
        }
      />
    );
  };
  // Reactions and the "n replies" line under a row (nothing when the document carries none), then the reaction and ⋯ buttons.
  const extras = (id: string, post: RoomPost) => {
    const chips = reactionChips(data, post, selfIds);
    const summary = threadSummary(data, id);
    return (
      <>
        {chips.length === 0 && !summary ? null : (
          <div class="post-extras">
            <Reactions chips={chips} onToggle={canReact ? (e, on) => toggle(post, e, on) : undefined} />
            {summary ? (
              <ThreadLine count={summary.count} names={summary.names} onOpen={() => setOpenThread(id)} />
            ) : null}
          </div>
        )}
        {actions(post)}
      </>
    );
  };
  const rowCount = items.length + waiting.length;
  const stick = useStickToBottom(`${items.length}:${waiting.length}:${waiting.map((w) => w.status).join()}`, rowCount);
  // Unread: rows others wrote after the last-seen marker. The divider sits where the marker was when this Room opened (or
  // when the reader last had nothing unread), and the marker moves up only while the reader is at the bottom.
  const seqOf = new Map(data.posts.map((p) => [p.id, p.seq]));
  const newest = data.posts.reduce((m, p) => Math.max(m, p.seq), 0);
  const anchor = useRef<number | null>(null);
  // With signals on, the marker is the relay's (this browser's own when the relay did not answer); the divider waits for it.
  const { signals, sig } = props;
  const local = readSeen(props.readStore, pond.pondId);
  if (anchor.current === null && sig.ready) anchor.current = startingSeen(sig.markers?.readUpTo, local);
  const unreadId = firstUnreadId(
    items.map((i) => ({ id: i.id, seq: seqOf.get(i.id) ?? 0, mine: i.kind === "message" && i.mine })),
    anchor.current ?? 0,
  );
  if (anchor.current !== null && !stick.away && unreadId === null) anchor.current = newest;
  useEffect(() => {
    if (stick.away || !sig.ready) return;
    writeSeen(props.readStore, pond.pondId, newest);
    if (newest > 0) signals?.markRead(newest);
  }, [stick.away, newest, pond.pondId, sig.ready]);
  // A post that @mentions this person: drawn lightly, and noticed once across devices (notifiedUpTo) when permitted.
  const selfName = self?.name ?? "";
  const mentionsMe = (text: string): boolean =>
    signals !== null && selfName !== "" && mentionParts(text, [selfName]).some((p) => p.mention);
  const mentionRows = items.flatMap((i) =>
    i.kind === "message" && !i.post.deletedAt && mentionsMe(i.post.text)
      ? [
          {
            seq: seqOf.get(i.id) ?? 0,
            mine: i.mine,
            title: `${i.author} mentioned you`,
            body: i.post.text.slice(0, 120),
          },
        ]
      : [],
  );
  useMentionNotices(
    signals,
    sig.ready
      ? mentionsToNotify(
          mentionRows,
          sig.markers?.notifiedUpTo ?? null,
          startingSeen(sig.markers?.readUpTo, local),
        ).map((m) => ({ seq: m.seq, title: `${m.title} in ${pond.name}`, body: m.body }))
      : [],
    signals !== null,
  );
  const typingPeople = othersIn(data.members, sig.typing, accountOf(data.members, state.selfId));
  const mentionNames = [...data.members.map((m) => m.name), ...data.ducks.map((d) => d.duckName ?? d.title)];
  const people = mentionTargets(data.ducks, data.members, state.selfId);

  const send = async (item: PendingPost): Promise<void> => {
    props.setPending((all) => all.map((p) => (p.postId === item.postId ? { ...p, status: "sending" } : p)));
    const result = await session.post(item.inboxId, item.text);
    props.setPending((all) =>
      all.map((p) => (p.postId === item.postId ? { ...p, status: result === "sent" ? "sent" : "failed" } : p)),
    );
  };
  const compose = async (text: string, asTask?: boolean): Promise<SendResult> => {
    const inboxId = session.newPostId();
    const item: PendingPost = { postId: roomPostIdOf(inboxId), inboxId, text, at: Date.now(), status: "sending" };
    props.setPending((all) => [...all, item]);
    const result = await session.post(inboxId, text);
    props.setPending((all) =>
      all.map((p) => (p.postId === item.postId ? { ...p, status: result === "sent" ? "sent" : "failed" } : p)),
    );
    if (asTask && result === "sent") await makeTask(item.postId);
    // A failure stays in the list under its own words, with Try again; the box clears either way.
    return "sent";
  };
  // A reply in a thread: `replyTo` the thread's root; the Owner's Mac makes it a thread reply (any post, not only a Task or plan card).
  const replyIn =
    (rootId: string) =>
    async (text: string): Promise<SendResult> => {
      const inboxId = session.newPostId();
      const item: PendingPost = {
        postId: roomPostIdOf(inboxId),
        inboxId,
        text,
        at: Date.now(),
        status: "sending",
        replyTo: rootId,
      };
      props.setPending((all) => [...all, item]);
      const result = await session.post(inboxId, text, rootId);
      props.setPending((all) =>
        all.map((p) => (p.postId === item.postId ? { ...p, status: result === "sent" ? "sent" : "failed" } : p)),
      );
      return "sent";
    };
  const root = openThread ? (data.posts.find((p) => p.id === openThread) ?? null) : null;
  const makeTask = async (messageId: string): Promise<void> => {
    props.setAsked((a) => [...a, messageId]);
    const result = await session.makeTask(messageId);
    if (result !== "sent") props.setAsked((a) => a.filter((id) => id !== messageId));
  };

  return (
    <div class={`room${root ? " with-thread" : ""}`} data-tab="room">
      {data.tasks.length > 0 ? (
        <section class="tasks" aria-label="Tasks" data-block="tasks">
          <h2>Tasks</h2>
          <ul>
            {data.tasks.map((t) => (
              <li key={t.id}>
                {taskLine(t)}
                {taskFailureLine(t) ? (
                  <span class={`task-note${t.needsYou ? " needs" : ""}`}>{taskFailureLine(t)}</span>
                ) : null}
                {taskFilesLine(t.files) ? <span class="task-note">{taskFilesLine(t.files)}</span> : null}
                <TaskMilestones milestones={t.milestones} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <div class="feed-wrap">
        <div class="feed" ref={stick.ref} onScroll={stick.onScroll} data-feed="room">
          {data.earlier ? <p class="earlier">{EARLIER_LINE}</p> : null}
          {items.length === 0 && waiting.length === 0 ? <p class="empty">The Room is empty.</p> : null}
          <ol>
            {/* One list, keyed by Room post id: a waiting message and the post it becomes share a key, so it never remounts. */}
            {[
              ...items.flatMap((item) => [
                ...(item.id === unreadId ? [<UnreadDivider key={`new:${item.id}`} />] : []),
                item.kind === "message" ? (
                  <li
                    key={item.id}
                    class={`msg${item.mine ? " mine" : ""}${!item.mine && mentionsMe(item.post.text) ? " mentions-me" : ""}`}
                    data-post={item.id}
                  >
                    {item.mine ? null : <Avatar name={item.author} small />}
                    <div class="bubble">
                      {item.mine ? null : <span class="who">{item.author}</span>}
                      <p>
                        <PostWords post={item.post} names={mentionNames} />
                      </p>
                      <Attachments blobs={item.post.deletedAt ? [] : item.post.blobs} />
                      {extras(item.id, item.post)}
                      {item.mine ? null : meta(item)}
                    </div>
                    {item.mine ? meta(item) : null}
                  </li>
                ) : item.kind === "trace" || item.kind === "relay" ? (
                  <FoldedLine key={item.id} item={item} age={age(now, item.at)} />
                ) : item.card ? (
                  <li key={item.id} class="card-post" data-post={item.id}>
                    <span class="duck" style={tint(item.duck)} aria-hidden="true" />
                    <div class="card-body">
                      <span class="card-who">
                        <strong>{item.duck}</strong> <span class="meta">{age(now, item.at)}</span>
                        {latestOf.get(item.duck) === item.id ? duckMark(duckState.get(item.duck)) : null}
                      </span>
                      <RoomCardView card={item.card} detail={item.detail} />
                      {extras(item.id, item.post)}
                    </div>
                  </li>
                ) : (
                  <li key={item.id} class="state-line" data-post={item.id}>
                    <span class="duck" style={tint(item.duck)} aria-hidden="true" />
                    <span class="line">
                      <strong>{item.duck}</strong> {item.post.deletedAt ? DELETED_LINE : item.text}
                      {item.canvases.map((c) => (
                        <OpenOnMac key={c.id} text={`Canvas “${c.title}”`} />
                      ))}
                    </span>
                    {latestOf.get(item.duck) === item.id ? duckMark(duckState.get(item.duck)) : null}
                    <span class="meta">{age(now, item.at)}</span>
                    {extras(item.id, item.post)}
                  </li>
                ),
              ]),
              ...waiting.map((p) => (
                <li key={p.postId} class="msg mine pending" data-post={p.postId} data-status={p.status}>
                  <div class="bubble">
                    <p>{p.text}</p>
                  </div>
                  {p.status === "failed" ? (
                    <span class="failure-line" role="alert">
                      {NOT_SENT}{" "}
                      <button type="button" class="link" onClick={() => void send(p)}>
                        {RETRY}
                      </button>
                    </span>
                  ) : (
                    <span class="meta" data-wait={state.ownerOffline && p.status === "sent" ? "mac" : undefined}>
                      {p.status === "sending" ? SENDING : state.ownerOffline ? waitingForMac(owner) : SENT}
                    </span>
                  )}
                </li>
              )),
            ]}
          </ol>
        </div>
        {stick.away ? <JumpToLatest count={stick.newCount} onJump={stick.jump} /> : null}
      </div>
      <TypingLine people={typingPeople} />
      <Composer
        readOnly={can.postRoom !== true}
        owner={owner}
        label="Message the Room"
        onType={signals ? () => signals.sendTyping() : undefined}
        placeholder="Message the Room"
        send={compose}
        taskOption={can.makeTask === true}
        mentions={people}
      />
      {root ? (
        <ThreadPanel
          root={root}
          rootText={root.card?.headline ?? root.text}
          data={data}
          selfIds={selfIds}
          now={now}
          readOnly={can.postRoom !== true}
          owner={owner}
          mentionNames={mentionNames}
          mentions={people}
          reply={canReact && !root.deletedAt ? replyIn(root.id) : null}
          actions={actions}
          onToggle={canReact ? toggle : undefined}
          pending={props.pending
            .filter((p) => p.replyTo === root.id && !landed.has(p.postId))
            .map((p) => ({ id: p.postId, text: p.text, failed: p.status === "failed" }))}
          onClose={() => setOpenThread(null)}
        />
      ) : null}
    </div>
  );
}

const taskWordsOf = (t: RoomTask): string =>
  taskWords({
    state: t.state,
    approver: t.approver ? firstName(t.approver) : null,
    stoppedBy: t.stoppedBy ? firstName(t.stoppedBy) : null,
    paused: t.paused,
    planReady: t.planState === "proposed",
  });

function DuckRow({ duck, now, pond }: { duck: Duck; now: number; pond: string }) {
  return (
    <li>
      <a
        class={duck.open === false ? "item closed" : "item"}
        href={href({ name: "duck", pondId: pond, duckId: duck.id })}
        data-duck={duck.id}
      >
        <span class="duck" style={tint(duck.id)} aria-hidden="true" />
        <span class="text">
          <strong>{duck.duckName ?? duck.title}</strong>
          <span class="sub">{duck.starterName}</span>
        </span>
        {duck.state === "waiting" && duck.waitingFor !== "approval" ? (
          <Warning />
        ) : duck.state === "working" ? (
          <Working />
        ) : (
          <span class="age">{age(now, duck.updatedAt)}</span>
        )}
      </a>
    </li>
  );
}

/** What the Ducks remember about this Pond, as the Owner's Mac published it. Read only here: the Owner edits on the Mac. */
function MemoryTab({ state, now }: { state: SessionState; now: number }) {
  const data = state.data!;
  const self = data.members.find((m) => m.id === state.selfId);
  const entries = memoryEntries(data.memory);
  return (
    <div class="ducks" data-tab="memory">
      <p class="note memory-sub">What your Ducks remember about this Pond</p>
      {entries.length === 0 ? (
        <p class="empty">{memoryEmptyLine()}</p>
      ) : (
        <section data-block="memory">
          <ul class="card list-card">
            {entries.map((e) => (
              <li key={e.id} class="item">
                <span class="text">
                  <strong>{e.text}</strong>
                  <span class="sub">{memoryLine(e, now, self?.name ?? "")}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function DucksTab(props: {
  pond: PondSummary;
  session: PondSession;
  state: SessionState;
  now: number;
  ducks: PendingDuck[];
  setDucks: (update: (d: PendingDuck[]) => PendingDuck[]) => void;
}) {
  const { pond, session, state, now } = props;
  const data = state.data!;
  const [starting, setStarting] = useState(false);
  const owner = firstName(pond.ownerName);
  const can = canOf(pond.role, state.selfId, data.policy);
  const groups = duckGroups(data.ducks);
  const shownRequests = new Set(data.ducks.flatMap((d) => (d.requestId ? [d.requestId] : [])));
  const waiting = props.ducks.filter((d) => !shownRequests.has(d.requestId));

  const start = async (text: string): Promise<SendResult> => {
    const requestId = `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const result = await session.startDuck({ requestId, text });
    if (result !== "sent") return result;
    // Kept until the Duck itself appears (its thread names this request) or the Owner declines.
    props.setDucks((all) => [...all, { requestId, text, status: "waiting" }]);
    setStarting(false);
    return "sent";
  };

  return (
    <div class="ducks" data-tab="ducks">
      {can.postRoom !== true ? null : starting ? (
        <Composer
          readOnly={can.postRoom !== true}
          owner={owner}
          label="First message for the new Duck"
          placeholder="What should the Duck do?"
          send={start}
        />
      ) : (
        <div class="start">
          <button type="button" class="outline" disabled={can.startDuck !== true} onClick={() => setStarting(true)}>
            Start a Duck
          </button>
          {can.startDuck !== true ? (
            <>
              <span class="note" data-reason="">
                {can.startDuck}
              </span>
              {can.askable.has("start-duck") ? (
                <AskOwner
                  session={session}
                  owner={owner}
                  action="start-duck"
                  asks={data.asks}
                  memberId={state.selfId}
                  now={now}
                  fallback="Start a Duck"
                />
              ) : null}
            </>
          ) : null}
        </div>
      )}
      {waiting.length > 0 ? (
        <ul class="card list-card" data-block="starting">
          {waiting.map((d) => (
            <li key={d.requestId} class="item starting" data-status={d.status}>
              <span class="duck" aria-hidden="true" />
              <span class="text">
                <strong>{d.text}</strong>
                <span class="sub">{can.approveStart === true ? "Starting…" : `Waiting for ${owner}`}</span>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {groups.working.length > 0 ? (
        <section data-block="working">
          <h2>Working</h2>
          <ul class="card list-card">
            {groups.working.map((d) => (
              <DuckRow key={d.id} duck={d} now={now} pond={pond.pondId} />
            ))}
          </ul>
        </section>
      ) : null}
      {groups.earlier.length > 0 ? (
        <section data-block="earlier">
          <h2>Earlier</h2>
          <ul class="card list-card">
            {groups.earlier.map((d) => (
              <DuckRow key={d.id} duck={d} now={now} pond={pond.pondId} />
            ))}
          </ul>
        </section>
      ) : null}
      {data.ducks.length === 0 && waiting.length === 0 ? <p class="empty">No Ducks yet.</p> : null}
    </div>
  );
}
