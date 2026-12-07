export type MirrorSenderKind = "duck" | "person" | "room";

export interface MirrorSender {
  kind: MirrorSenderKind;
  name: string;
  avatarUrl?: string;
}

/** What goes out: one Room post, as text, with who said it. */
export interface MirrorMessage {
  pondId: string;
  postId: string;
  text: string;
  sender: MirrorSender;
}

export interface MirrorCapabilities {
  /** A sent post can be edited in place. */
  edit: boolean;
  /** The platform shows the sender's own name and picture; false means the text carries a `**Name:**` prefix. */
  customSender: boolean;
}

/** One chat platform. The core knows nothing else about it. */
export interface MirrorAdapter {
  readonly platform: string;
  readonly capabilities: MirrorCapabilities;
  /** Sends a post to the binding's target. Resolves the platform's message id, or null when it gives none. May throw: the core retries. */
  post(target: string, msg: MirrorMessage): Promise<string | null>;
  /** Edits a sent post. False when the platform refused. */
  edit(target: string, externalId: string, msg: MirrorMessage): Promise<boolean>;
  /**
   * For a platform whose post returns no id: finds the id of the message just sent (Cliq reads the channel's recent
   * messages). Null when it cannot be found; the card then posts a new line on its next update instead of editing.
   */
  resolveId?: ((target: string, sent: MirrorMessage) => Promise<string | null>) | undefined;
}
