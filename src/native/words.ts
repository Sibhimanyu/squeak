// Owns the one stop-word list and the one word tokenizer (options pick each caller's flavour) for the decider and Tasks.
// Must not change what either caller scores: the options reproduce each caller's old rules exactly.

export const STOP_WORDS = new Set(
  "the and for with that this from into have has not but are was were you your can could would should please just then them they there their what when where which will its our out all any new use using about also more some like need want make let get got one two".split(
    " ",
  ),
);

export interface WordOptions {
  /** Split camelCase boundaries (`fooBar` gives foo, bar) before lowercasing. */
  splitCamel?: boolean;
  /** Keep ' and - inside a word and drop a trailing `'s` (`don't`, `well-known`) instead of splitting on them. */
  keepJoiners?: boolean;
}

/** Lowercase words of 3+ characters, plural "s" dropped, no stop words, in order with repeats. */
export function tokenize(text: string, opts: WordOptions = {}): string[] {
  const spaced = opts.splitCamel ? text.replace(/([a-z0-9])([A-Z])/g, "$1 $2") : text;
  const pattern = opts.keepJoiners ? /[a-z0-9][a-z0-9'-]*/g : /[a-z0-9]+/g;
  const out: string[] = [];
  for (const raw of spaced.toLowerCase().match(pattern) ?? []) {
    let w = opts.keepJoiners ? raw.replace(/'s$/, "") : raw;
    if (w.length > 4 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
    if (w.length >= 3 && !STOP_WORDS.has(w)) out.push(w);
  }
  return out;
}
