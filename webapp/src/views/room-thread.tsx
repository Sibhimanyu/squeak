// The Room's threads and reactions (19.9; the Mac draws the same, mock docs/mocks/2026-11-30/room): the reaction chips under a
// post, the "n replies · names" line, and the Thread side panel with its Reply in thread box. Each draws what the documents
// carry; none decides anything, and a post with no thread fields draws no extra row.

import { age } from "../format.js";
import { reactionChips, threadReplies, type ReactionChip } from "../pond/threads.js";
import { firstName } from "../pond/derive.js";
import type { PondData } from "../pond/feed.js";
import type { RoomPost } from "../pond/room-format.js";
import {
  CLOSE_THREAD,
  DELETED_LINE,
  EDITED_MARK,
  NO_REPLIES_YET,
  NOT_SENT,
  REPLY_IN_THREAD,
  THREAD_TITLE,
  threadLine,
} from "../pond/room-copy.js";
import { Avatar } from "./marks.js";
import { Composer } from "./parts.js";
import { MentionText } from "./room-parts.js";
import type { MentionTarget } from "../pond/mentions.js";
import type { PondRole } from "../../../src/shared/shapes.js";
import type { SendResult } from "../pond/session.js";

/** A post's words, or "Message deleted" for a tombstone; an edited one carries "(edited)". */
export function PostWords({ post, names }: { post: RoomPost; names: readonly string[] }) {
  if (post.deletedAt) return <span class="deleted">{DELETED_LINE}</span>;
  return (
    <>
      <MentionText text={post.text} names={names} />
      {post.editedAt ? <span class="edited"> {EDITED_MARK}</span> : null}
    </>
  );
}

const chipTitle = (c: ReactionChip): string => c.names.join(", ");

/** Reactions under a post: the emoji and who reacted; yours is outlined. Read only: reacting is the Owner's Mac's to apply. */
export function Reactions({ chips }: { chips: readonly ReactionChip[] }) {
  if (chips.length === 0) return null;
  return (
    <ul class="reacts" aria-label="Reactions" data-block="reactions">
      {chips.map((c) => (
        <li
          key={c.emoji}
          class={`rx${c.mine ? " mine" : ""}`}
          data-emoji={c.emoji}
          data-mine={c.mine ? "" : undefined}
          title={chipTitle(c)}
        >
          <span class="em" aria-hidden="true">
            {c.emoji}
          </span>
          <span class="who-list">{c.names.join(", ")}</span>
        </li>
      ))}
    </ul>
  );
}

/** "2 replies · Upma, Asha": a button that opens the thread panel. */
export function ThreadLine(props: { count: number; names: readonly string[]; onOpen: () => void }) {
  return (
    <button type="button" class="thr" data-thread-open="" onClick={props.onOpen}>
      <b>{threadLine(props.count, props.names)}</b>
    </button>
  );
}

function Reply(props: {
  post: RoomPost;
  data: PondData;
  selfIds: readonly string[];
  now: number;
  mention: readonly string[];
}) {
  const { post, data } = props;
  return (
    <li class="thread-reply" data-reply={post.id}>
      <Avatar name={post.author.name} small />
      <div class="body">
        <span class="who">
          {firstName(post.author.name)} <span class="meta">{age(props.now, post.at)}</span>
        </span>
        <p>
          <PostWords post={post} names={props.mention} />
        </p>
        <Reactions chips={reactionChips(data, post, props.selfIds)} />
      </div>
    </li>
  );
}

export interface ThreadPanelProps {
  root: RoomPost;
  /** The root drawn as the Room draws it (a card's headline, or the message's words). */
  rootText: string;
  data: PondData;
  selfIds: readonly string[];
  now: number;
  role: PondRole;
  owner: string;
  mentionNames: readonly string[];
  mentions: MentionTarget[];
  /** Null when the Owner's Mac does not take replies here (only a Task's card and a plan card do). */
  reply: ((text: string) => Promise<SendResult>) | null;
  pending: { id: string; text: string; failed: boolean }[];
  onClose: () => void;
}

/** The Thread side panel: the root on top, the replies below, and a Reply in thread box. */
export function ThreadPanel(p: ThreadPanelProps) {
  const replies = threadReplies(p.data, p.root.id);
  return (
    <aside class="thread-panel" aria-label={THREAD_TITLE} data-panel="thread">
      <header>
        <h2>{THREAD_TITLE}</h2>
        <button type="button" class="link" aria-label={CLOSE_THREAD} data-thread-close="" onClick={p.onClose}>
          Close
        </button>
      </header>
      <div class="thread-body">
        <div class="thread-root" data-root={p.root.id}>
          <span class="who">
            {firstName(p.root.author.name)} <span class="meta">{age(p.now, p.root.at)}</span>
          </span>
          <p>{p.root.deletedAt ? <span class="deleted">{DELETED_LINE}</span> : p.rootText}</p>
          <Reactions chips={reactionChips(p.data, p.root, p.selfIds)} />
        </div>
        {replies.length === 0 && p.pending.length === 0 ? <p class="note">{NO_REPLIES_YET}</p> : null}
        <ol class="thread-replies">
          {replies.map((r) => (
            <Reply key={r.id} post={r} data={p.data} selfIds={p.selfIds} now={p.now} mention={p.mentionNames} />
          ))}
          {p.pending.map((x) => (
            <li key={x.id} class="thread-reply pending" data-reply={x.id}>
              <div class="body">
                <p>{x.text}</p>
                {x.failed ? (
                  <span class="failure-line" role="alert">
                    {NOT_SENT}
                  </span>
                ) : null}
              </div>
            </li>
          ))}
        </ol>
      </div>
      {p.reply ? (
        <Composer
          role={p.role}
          owner={p.owner}
          label={REPLY_IN_THREAD}
          placeholder={REPLY_IN_THREAD}
          send={p.reply}
          taskOption={false}
          mentions={p.mentions}
        />
      ) : null}
    </aside>
  );
}
