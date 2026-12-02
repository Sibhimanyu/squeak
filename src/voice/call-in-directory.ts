// The chat directory: what the gateway reads to offer a caller a menu. `buildDirectory` makes the list (items, workspaces,
// the chat behind each number, where a new chat may start, its version); `Directory` publishes it as a sealed document,
// keeps the versions a message may still name, and writes the prompts' audio documents. Nothing here hears a recording.
import crypto from "node:crypto";

import { chunkClips, type Clip } from "./clips.js";
import { canAsk, type DirectoryDependencies, type MemoTarget } from "./call-in-types.js";
import { macSays } from "./prompts.js";
import { uploadPrompts } from "./inbound-flow.js";
import { numberRepeats } from "./spoken-labels.js";
import { MENU_CHOICES } from "./voice-constants.js";
import { fixedMemoReadBackSpeech, fixedNewChatReadBackSpeech } from "./read-back-parts.js";
import {
  audioDocId,
  audioPath,
  DIR_KIND,
  dirPath,
  MAX_AUDIO_DOCS,
  MAX_CHOICES,
  MAX_WORKSPACES,
  REPLY_AUDIO_PREFIX,
  sealAudio,
  sealDirectory,
  type DirectoryDoc,
  type DirectoryItem,
  type DirectoryWorkspace,
} from "./memo-protocol.js";

/** Most recording passes for one list's prompts (each up to a minute of speech). */
const MAX_AUDIO_PASSES = 8;
/** A digest of what an audio document holds: the clips' words and audio, in order. */
const clipsDigest = (clips: readonly Clip[]): string => {
  const hash = crypto.createHash("sha256");
  for (const clip of clips) hash.update(clip.text).update("\0").update(clip.mulaw).update("\0");
  return hash.digest("hex");
};
export const KEEP_VERSIONS = 8;
const REPUBLISH_MS = 30 * 60_000;
/** A list version is kept this long after a message last named it. */
export const VERSION_TTL_MS = 30 * 60_000;
const MAX_SPOKEN_LABEL = 60;

/** A model's name as said on a phone line: "Opus 5.5 · 1M" is "Opus 5.5, 1M". */
export function spokenModelLabel(label: string): string {
  return label.replace(/\s*·\s*/g, ", ").trim();
}

/** A workspace name read aloud: no longer than 60 characters, cut at a word. */
function spokenLabel(label: string): string {
  if (label.length <= MAX_SPOKEN_LABEL) return label;
  const cut = label.slice(0, MAX_SPOKEN_LABEL);
  const space = cut.lastIndexOf(" ");
  return (space > 20 ? cut.slice(0, space) : cut).trimEnd();
}

export interface BuiltDirectory {
  caller: string | null;
  targets: MemoTarget[];
  items: DirectoryItem[];
  workspaces: DirectoryWorkspace[] | undefined;
  newChatSpaces: Array<{ workspaceId: string; label: string }>;
  last: DirectoryDoc["last"];
  fillers: ReturnType<NonNullable<DirectoryDependencies["fillers"]>>;
  /** A digest of everything the list says, so an unchanged list is not published again. */
  version: string;
}

/** The list as it stands now, from what the dependencies report. Writes nothing. */
export function buildDirectory(deps: DirectoryDependencies): BuiltDirectory {
  const all = deps.targets();
  const caller = deps.caller();
  const favorites = [...(deps.favorites?.() ?? [])].sort((a, b) => a.n - b.n).slice(0, MAX_WORKSPACES);
  let targets: MemoTarget[];
  let items: DirectoryItem[];
  let workspaces: DirectoryWorkspace[] | undefined;
  const newChatSpaces: Array<{ workspaceId: string; label: string }> = [];
  /** The workspace key behind each of `workspaces`, in order. */
  const workspaceKeys: string[] = [];
  // Automatic workspaces: the distinct workspaces of the chats no favourite holds, newest chat first.
  const favoriteKeys = new Set(favorites.map((f) => f.workspace));
  const rest = all.filter((x) => !x.workspace || !favoriteKeys.has(x.workspace));
  const autoKeys: string[] = [];
  for (const t of rest) if (t.workspace && !autoKeys.includes(t.workspace)) autoKeys.push(t.workspace);
  if (favorites.length === 0 && autoKeys.length < 2) {
    targets = all.slice(0, MENU_CHOICES);
    items = targets.map((t, index) => ({ n: index + 1, label: t.label }));
  } else {
    targets = [];
    const room = () => targets.length < MAX_CHOICES;
    const chatsOf = (key: string, from: MemoTarget[]): DirectoryItem[] => {
      const chats: DirectoryItem[] = [];
      for (const t of from.filter((x) => x.workspace === key).slice(0, MAX_WORKSPACES)) {
        if (!room()) break;
        targets.push(t);
        chats.push({ n: chats.length + 1, label: t.label, choice: targets.length });
      }
      return chats;
    };
    workspaces = favorites.map((fav) => {
      workspaceKeys.push(fav.workspace);
      return { n: fav.n, label: spokenLabel(fav.label), chats: chatsOf(fav.workspace, all) };
    });
    const used = new Set(favorites.map((f) => f.n));
    const grouped = new Set<string>();
    for (const key of autoKeys) {
      let n = 1;
      while (used.has(n)) n++;
      if (n > MAX_WORKSPACES || workspaces.length >= MAX_WORKSPACES) break;
      used.add(n);
      grouped.add(key);
      workspaceKeys.push(key);
      const first = rest.find((x) => x.workspace === key)!;
      workspaces.push({ n, label: spokenLabel(first.workspaceLabel ?? first.label), chats: chatsOf(key, rest) });
    }
    const numbered = numberRepeats(workspaces.map((w) => w.label));
    workspaces = workspaces.map((w, i) => ({ ...w, label: numbered[i]! }));
    // Where a new chat may be started (an add-on that offers it): only workspaces Conductor knows, at most nine.
    const newChat = deps.newChat;
    if (newChat?.supported()) {
      workspaces = workspaces.map((w, i) => {
        if (newChatSpaces.length >= MAX_WORKSPACES) return w;
        const workspaceId = newChat.workspaceId(workspaceKeys[i]!);
        if (!workspaceId) return w;
        newChatSpaces.push({ workspaceId, label: w.label });
        return { ...w, newChat: newChatSpaces.length };
      });
    }
    items = [];
    for (const t of rest.filter((x) => !x.workspace || !grouped.has(x.workspace)).slice(0, MENU_CHOICES)) {
      if (!room()) break;
      targets.push(t);
      items.push({ n: items.length + 1, label: t.label, choice: targets.length });
    }
  }
  // The newest chat waiting on the person, offered first, only when the owner turned it on (default: straight to
  // "Which workspace?"). "The last one you used" is gone for good (`lastChat` stays unwired). The pick is always one
  // of `targets` (put at the end, off every menu, when no menu lists it), so a memo or a status can name it.
  let last: DirectoryDoc["last"];
  if (deps.offerWaitingChat?.()) {
    const waiting = all.find((t) => t.waiting);
    if (waiting) {
      let index = targets.findIndex((t) => t.target === waiting.target);
      if (index < 0 && targets.length < MAX_CHOICES) {
        targets.push(waiting);
        index = targets.length - 1;
      }
      if (index >= 0) last = { choice: index + 1, label: waiting.label, why: "waiting" };
    }
  }
  const fillers = deps.fillers?.() ?? null;
  const version = crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        items,
        workspaces,
        caller,
        last,
        terse: Boolean(deps.terse?.()),
        fillers,
        newChat: newChatSpaces.map((space) => space.workspaceId),
        voice: deps.voiceKey?.() ?? null,
        targets: targets.map((t) => t.target),
      }),
    )
    .digest("hex")
    .slice(0, 12);
  return { caller, targets, items, workspaces, newChatSpaces, last, fillers, version };
}

/** What `Directory` asks of the session that owns it. */
export interface DirectoryHooks {
  now: () => number;
  /** Saves the call state (the versions are part of it). */
  persist: () => void;
  stopped: () => boolean;
  /** Whether this Mac can take a recording in pieces (the directory says so). */
  canParts: () => boolean;
}

export class Directory {
  /** Directory versions the gateway may still be reading from, each as the targets by number. */
  readonly versions = new Map<string, string[]>();
  /** Per directory version: the workspaces a chat may be started in, by a workspace's `newChat` index. */
  readonly newChatSpaces = new Map<string, Array<{ workspaceId: string; label: string }>>();
  /** When a message last named each directory version. */
  readonly versionUsed = new Map<string, number>();
  private published: { version: string; at: number } | null = null;
  /** Audio document ids written for each directory version, so they go when the version does. */
  private readonly audioDocs = new Map<string, string[]>();
  /** What each audio document written holds (a digest of its clips), so an unchanged one is reused, not rewritten. */
  private readonly audioDigests = new Map<string, string>();
  private swept = false;

  constructor(
    private readonly deps: DirectoryDependencies,
    private readonly hooks: DirectoryHooks,
  ) {}

  private now(): number {
    return this.hooks.now();
  }

  /** Loads the versions an earlier run saved, dropping what has expired. */
  restore(
    saved: Array<{
      version: string;
      targets: string[];
      spaces: Array<{ workspaceId: string; label: string }>;
      usedAt: number;
    }>,
    now: number,
  ): void {
    for (const v of saved) {
      if (now - v.usedAt > VERSION_TTL_MS) continue;
      this.versions.set(v.version, v.targets);
      this.newChatSpaces.set(v.version, v.spaces);
      this.versionUsed.set(v.version, v.usedAt);
    }
    while (this.versions.size > KEEP_VERSIONS) this.dropVersion(this.versions.keys().next().value as string);
  }

  /** The versions as `call-state.ts` saves them. */
  snapshot(
    now: number,
  ): Array<{
    version: string;
    targets: string[];
    spaces: Array<{ workspaceId: string; label: string }>;
    usedAt: number;
  }> {
    return [...this.versions].map(([version, targets]) => ({
      version,
      targets,
      spaces: this.newChatSpaces.get(version) ?? [],
      usedAt: this.versionUsed.get(version) ?? now,
    }));
  }

  dropVersion(version: string): void {
    this.versions.delete(version);
    this.newChatSpaces.delete(version);
    this.versionUsed.delete(version);
  }

  /** Writes the list of who can take a message, when it changed (or is getting old). */
  async publish(): Promise<void> {
    // Phone calls are off: the list is not refreshed, and nothing a caller leaves is taken (the app also stops the inbox).
    if (this.deps.enabled && !this.deps.enabled()) return;
    const { caller, targets, items, workspaces, newChatSpaces, last, fillers, version } = buildDirectory(this.deps);
    const at = this.now();
    if (this.published?.version === version && at - this.published.at < REPUBLISH_MS) return;
    this.versions.set(
      version,
      targets.map((t) => t.target),
    );
    this.newChatSpaces.set(version, newChatSpaces);
    this.versionUsed.set(version, this.versionUsed.get(version) ?? at);
    // A version no message has named for a while goes too (the newest is kept whatever its age).
    for (const known of [...this.versions.keys()]) {
      if (known !== version && at - (this.versionUsed.get(known) ?? at) > VERSION_TTL_MS) this.dropVersion(known);
    }
    while (this.versions.size > KEEP_VERSIONS) this.dropVersion(this.versions.keys().next().value as string);
    for (const known of [...this.newChatSpaces.keys()]) if (!this.versions.has(known)) this.newChatSpaces.delete(known);
    this.hooks.persist();
    const doc: DirectoryDoc = {
      v: 1,
      at,
      version,
      caller,
      items,
      ...(workspaces ? { workspaces } : {}),
      ...(last ? { last } : {}),
      ...(canAsk(this.deps) ? { ask: true as const } : {}),
      ...(this.deps.terse?.() ? { terse: true as const } : {}),
      ...(fillers ? { fillers } : {}),
      ...(this.hooks.canParts() ? { upParts: true as const } : {}),
    };
    const audio = this.audioDocs.get(version);
    await this.deps.store.set(
      dirPath(this.deps.channel),
      sealDirectory(this.deps.key, audio ? { ...doc, audio } : doc),
    );
    this.published = { version, at };
    void this.dropStaleAudio().catch(() => undefined);
    // The recordings take a while to make: the list is already out, and the audio follows as separate documents.
    if (this.deps.audioClips) void this.publishAudio(doc).catch(() => undefined);
  }

  /** Renders the call-in prompts, writes them as audio documents, then names them in the list (same version). */
  private async publishAudio(doc: DirectoryDoc): Promise<void> {
    const { store, channel, key } = this.deps;
    // Only what the add-on says itself, menus first and cut to what the audio documents hold: the Mac's own lines ride
    // in the messages that carry them.
    const texts = uploadPrompts(doc);
    const voiceKey = this.deps.voiceKey?.() ?? null;
    // One pass records at most a minute of speech (PromptClipCache), so a slow voice leaves most prompts to the
    // add-on's own (Piper). Each pass is published as soon as it is made, then the next records what is still missing
    // (the made ones are cached), until all are there, a pass adds nothing, or the list or the voice changed.
    let previous = -1;
    for (let pass = 0; pass < MAX_AUDIO_PASSES; pass += 1) {
      const clips = await this.deps.audioClips!(texts);
      if (this.hooks.stopped()) return;
      const stale = this.published?.version !== doc.version || (this.deps.voiceKey?.() ?? null) !== voiceKey;
      const more = !stale && clips.length < texts.length && clips.length > previous && pass + 1 < MAX_AUDIO_PASSES;
      previous = clips.length;
      if (clips.length > 0) {
        const groups = chunkClips(clips).slice(0, MAX_AUDIO_DOCS);
        const ids: string[] = [];
        for (const [index, group] of groups.entries()) {
          // A document whose clips are unchanged is not written again (the database's bandwidth is the owner's): one an
          // earlier pass or a still-kept version already holds is named as it is.
          const digest = clipsDigest(group);
          const held = [...this.audioDigests].find(([docId, held]) => held === digest && this.audioHeld(docId));
          if (held) {
            ids.push(held[0]);
            continue;
          }
          const id = audioDocId(doc.version, index);
          await store.set(audioPath(channel, id), sealAudio(key, id, doc.version, group, this.now()));
          this.audioDigests.set(id, digest);
          ids.push(id);
        }
        // A newer list came out while this rendered: its own audio follows; this one's documents are cleaned with it.
        this.audioDocs.set(doc.version, ids);
        if (this.published?.version === doc.version) {
          await store.set(dirPath(channel), sealDirectory(key, { ...doc, audio: ids }));
        }
      }
      if (!more) break;
    }
    this.deps.audioPublished?.(doc.version, voiceKey);
    await this.dropStaleAudio();
    if (this.deps.prepareMacSays && !this.hooks.stopped()) {
      const labels = [...doc.items, ...(doc.workspaces ?? []).flatMap((w) => w.chats)].map((i) => i.label);
      await this.deps.prepareMacSays(macSays(labels)).catch(() => undefined);
    }
    if (this.deps.prepareReadBack && !this.hooks.stopped()) {
      const labels = [...doc.items, ...(doc.workspaces ?? []).flatMap((w) => w.chats)].map((i) => i.label);
      await this.deps.prepareReadBack(labels, canAsk(this.deps)).catch(() => undefined);
    }
    if (this.deps.prepareSpeech && this.deps.streamsReadBack?.() && !this.hooks.stopped()) {
      const labels = [...doc.items, ...(doc.workspaces ?? []).flatMap((w) => w.chats)].map((i) => i.label);
      const model = this.deps.newChat?.model();
      const names = (doc.workspaces ?? []).map((w) => w.label);
      const spoken = model ? spokenModelLabel(model.label) : undefined;
      const texts = [
        ...fixedMemoReadBackSpeech(labels, canAsk(this.deps)),
        ...fixedNewChatReadBackSpeech(names, spoken),
      ];
      await this.deps.prepareSpeech(texts).catch(() => undefined);
    }
  }

  /** Whether an audio document written earlier is still named by a kept version (or by the pass being made). */
  private audioHeld(id: string): boolean {
    for (const [version, ids] of this.audioDocs) if (this.versions.has(version) && ids.includes(id)) return true;
    return false;
  }

  /** Deletes audio documents of directory versions no longer kept (and, once, ones a restart left behind). */
  private async dropStaleAudio(): Promise<void> {
    const { store, channel } = this.deps;
    const keep = new Set<string>();
    for (const version of this.versions.keys()) for (const id of this.audioDocs.get(version) ?? []) keep.add(id);
    for (const [version, ids] of [...this.audioDocs]) {
      if (this.versions.has(version)) continue;
      this.audioDocs.delete(version);
      await Promise.all(
        ids
          .filter((id) => !keep.has(id))
          .map((id) => {
            this.audioDigests.delete(id);
            return store.delete(audioPath(channel, id)).catch(() => undefined);
          }),
      );
    }
    if (this.swept) return;
    this.swept = true;
    for (const { id } of await store.list(`channels/${channel}/${DIR_KIND}`)) {
      if (id.startsWith(REPLY_AUDIO_PREFIX)) await store.delete(audioPath(channel, id)).catch(() => undefined);
      else if (id.startsWith("audio-") && !keep.has(id))
        await store.delete(audioPath(channel, id)).catch(() => undefined);
    }
  }
}
