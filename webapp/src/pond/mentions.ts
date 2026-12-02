// @mentions in the Room composer. A mention is plain text, "@Pixel": the Owner's Mac routes by the text itself
// (`mentionedToken`, src/native/conversation.ts), so the signed post document gains no field. This file finds the
// "@word" being typed, filters the Pond's people and Ducks, inserts the pick, and splits a sent text so its mentions can be drawn.

import type { Duck } from "./duck-format.js";
import type { Member } from "./people-format.js";

export interface MentionTarget {
  name: string;
  kind: "person" | "duck";
}

export interface MentionQuery {
  /** Index of the "@". */
  start: number;
  /** What was typed after it. */
  typed: string;
}

/** The "@word" the caret is in, or null. The "@" must start the text or follow a space. */
export function mentionQuery(text: string, caret: number): MentionQuery | null {
  const upto = text.slice(0, caret);
  const at = upto.lastIndexOf("@");
  if (at < 0 || (at > 0 && !/\s/.test(upto[at - 1]!))) return null;
  const typed = upto.slice(at + 1);
  return /\n/.test(typed) || /\s$/.test(typed) || typed.length > 40 ? null : { start: at, typed };
}

/** Ducks first (the common ask), then people; the person typing is not listed. */
export function mentionTargets(ducks: readonly Duck[], members: readonly Member[], selfId: string): MentionTarget[] {
  const out: MentionTarget[] = [];
  const seen = new Set<string>();
  const add = (name: string, kind: MentionTarget["kind"]): void => {
    const key = name.toLowerCase();
    if (!name.trim() || seen.has(key)) return;
    seen.add(key);
    out.push({ name, kind });
  };
  for (const d of ducks) if (d.open !== false) add(d.duckName ?? d.title, "duck");
  for (const m of members) if (m.id !== selfId) add(m.name, "person");
  return out;
}

/** The targets whose name starts with, or has a word starting with, what was typed. */
export function matchTargets(targets: readonly MentionTarget[], typed: string): MentionTarget[] {
  const t = typed.trim().toLowerCase();
  if (!t) return [...targets];
  return targets.filter(
    (x) =>
      x.name
        .toLowerCase()
        .split(/\s+/)
        .some((w) => w.startsWith(t)) || x.name.toLowerCase().startsWith(t),
  );
}

/** The text with the typed "@word" replaced by "@Name " and where the caret goes. */
export function insertMention(
  text: string,
  q: MentionQuery,
  caret: number,
  name: string,
): { text: string; caret: number } {
  const insert = `@${name} `;
  return { text: text.slice(0, q.start) + insert + text.slice(caret), caret: q.start + insert.length };
}

export type MentionPart = { text: string; mention: boolean };

/** A sent text split into plain and mention parts, longest name first so "@Pixel Two" beats "@Pixel". */
export function mentionParts(text: string, names: readonly string[]): MentionPart[] {
  const sorted = [...names].filter((n) => n.trim()).sort((a, b) => b.length - a.length);
  const parts: MentionPart[] = [];
  let plain = "";
  let i = 0;
  while (i < text.length) {
    const hit =
      text[i] === "@" && (i === 0 || /\s/.test(text[i - 1]!))
        ? sorted.find(
            (n) =>
              text.slice(i + 1, i + 1 + n.length).toLowerCase() === n.toLowerCase() &&
              !/\w/.test(text[i + 1 + n.length] ?? " "),
          )
        : undefined;
    if (hit) {
      if (plain) parts.push({ text: plain, mention: false });
      plain = "";
      parts.push({ text: text.slice(i, i + 1 + hit.length), mention: true });
      i += 1 + hit.length;
    } else plain += text[i++];
  }
  if (plain) parts.push({ text: plain, mention: false });
  return parts;
}
