export type MirrorSenderKind = "duck" | "person" | "room";

export interface MirrorSender {
  kind: MirrorSenderKind;
  name: string;
  avatarUrl?: string;
  /** A Duck's colour seed (the daemon's `colourSeed`, never the session id): what its picture's colour comes from. */
  colourSeed?: string;
  /**
   * A person who is the Pond's Owner, posting as themselves: the platform's connection speaks as them (their real
   * identity), not a bot. EXTENSION POINT: a later opt-in "Post as me" for a linked Member would add a second flag here
   * and a second connection in the adapter (unverified whether another user's shared connection works from the bot's
   * handler); nothing builds it yet.
   */
  self?: true;
}

/** Where a reply goes: the outside message its thread hangs from, and the thread's own chat once the platform has said. */
export interface MirrorThreadRef {
  rootExternalId: string;
  chatId: string | null;
}

/** A button on a card: the platform shows `label` and sends `key` back on a tap (see `room-card-taps.ts`). */
export interface MirrorButton {
  label: string;
  key: string;
}

/** What goes out: one Room post, as text, with who said it. */
export interface MirrorMessage {
  pondId: string;
  postId: string;
  text: string;
  sender: MirrorSender;
  /** Set when the post is a reply in a Room thread whose root is on the platform: send it into that thread. */
  thread?: MirrorThreadRef;
  /**
   * A reply under another mirrored post (a Task's first line), by that post's id; the thread is found when this is sent,
   * because the first line may still be in flight when the reply is queued. No thread known: it goes to the channel.
   */
  threadUnder?: string;
  /** A quoted Room post, if mirrored. An already-known conversation thread takes precedence. */
  quoteUnder?: string;
  /** The platform address of the quoted message, resolved at the head of the outbox. */
  replyToExternalId?: string;
  /** Buttons whose tap comes back as a record carrying the button's `key`. Only a card the platform takes buttons on. */
  buttons?: MirrorButton[];
}

export interface MirrorCapabilities {
  /** A sent post can be edited in place. */
  edit: boolean;
  /** The platform shows the sender's own name and picture; false means the text carries a `**Name:**` prefix. */
  customSender: boolean;
  /** The platform has threads under a message (a reply can carry `thread`). Absent: no. */
  threads?: boolean;
}

/**
 * Thrown by an adapter's `post` when the platform accepted the command but its answer (the message id) never came back.
 * The post is done: the core records it without an id and never posts it again.
 */
export class PostAnswerLost extends Error {
  constructor(message = "The platform took the post but its answer was lost") {
    super(message);
    this.name = "PostAnswerLost";
  }
}

/**
 * Thrown by an adapter's `post` or `edit` when the platform refused this message for good (a 4xx, an empty body, threads
 * off): retrying can never work. The core does not retry it or hold the lane for it: it moves the send to a dead letter
 * with `reason` and sends the next one.
 */
export class PermanentRefusal extends Error {
  constructor(
    readonly reason: string,
    message = `The platform refused the post for good: ${reason}`,
  ) {
    super(message);
    this.name = "PermanentRefusal";
  }
}

/** One chat platform. The core knows nothing else about it. */
export interface MirrorAdapter {
  readonly platform: string;
  readonly capabilities: MirrorCapabilities;
  /** Sends a post to the binding's target. Resolves the platform's message id, or null when it gives none. May throw: the core retries. */
  post(target: string, msg: MirrorMessage): Promise<string | null>;
  /** Optional platform-sized messages, in order. The outbox tracks each returned part independently. */
  split?(msg: MirrorMessage): MirrorMessage[];
  /** Compares sent parts with platform history. Missing must be established by a covered read window. */
  readDelivery?(
    target: string,
    thread: MirrorThreadRef | undefined,
    since: number,
  ): Promise<{
    messages: ReadonlyMap<string, string>;
    covers(at: number): boolean;
    matches(actual: string, expected: MirrorMessage): boolean;
  } | null>;
  /** Edits a sent post. False when the platform refused. */
  edit(target: string, externalId: string, msg: MirrorMessage): Promise<boolean>;
  /**
   * Deletes a sent post on the platform (the Room deleted it). False when the platform refused. Absent: the platform
   * cannot, and a deleted post stays there.
   */
  delete?: ((target: string, externalId: string, thread?: MirrorThreadRef) => Promise<boolean>) | undefined;
  /**
   * For a platform whose post returns no id: finds the id of the message just sent (Cliq reads the channel's recent
   * messages). Null when it cannot be found; the card then posts a new line on its next update instead of editing.
   */
  /**
   * After a post failed in a way where the platform may still have posted it (a timeout, no answer): the id of that
   * message when it is among the channel's last few, from the expected sender with the same text. Null: it looked and it is
   * not there. Throws when it could not look (the read failed too): the caller then knows nothing.
   */
  findPosted?: ((target: string, msg: MirrorMessage) => Promise<string | null>) | undefined;
  resolveId?: ((target: string, sent: MirrorMessage) => Promise<string | null>) | undefined;
}
