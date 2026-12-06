// Owns which topic a Memory entry sits under: the five topics, their order and labels, and the keyword rules that pick one
// for an entry nobody has filed (a new Duck lesson, an older entry read for the first time). Must not call a model, touch
// the store or decide who may change a topic (the notebook service does that).

export const MEMORY_TOPICS = [
  { id: "run", label: "How to run it" },
  { id: "preferences", label: "Your preferences" },
  { id: "watch", label: "Watch out for" },
  { id: "people", label: "People and access" },
  { id: "other", label: "Other" },
] as const;

export type MemoryTopic = (typeof MEMORY_TOPICS)[number]["id"];

export const isMemoryTopic = (v: unknown): v is MemoryTopic => MEMORY_TOPICS.some((t) => t.id === v);

// First match wins, in this order: a warning beats a how-to ("never run X on this Mac" is a warning).
const RULES: Array<[MemoryTopic, RegExp]> = [
  [
    "watch",
    /\b(never|don't|do not|avoid|careful|beware|watch out|warning|breaks?|freezes?|crash(?:es)?|fails?|flaky|429|only from|misses|must not|mustn't)\b/i,
  ],
  [
    "people",
    /\b(access|permissions?|token|credentials?|login|sign[- ]?in|invite[ds]?|members?|owner|admin|account|sso|oauth|api key)\b/i,
  ],
  [
    "preferences",
    /\b(prefers?|preferences?|i like|likes|wants?|always|newest first|neutral|wording|style|tone|naming|spell|format)\b/i,
  ],
  [
    "run",
    /\b(run|runs|running|start|starts|build|builds|install|tests?|deploy|deploys|launch|serve|port|npm|yarn|pnpm|swift|xcode|make|script|command|setup|set up|compile|lint|ci)\b|`[^`]+`/i,
  ],
];

/** The topic a keyword rule gives `text`; "other" when none fits. Pure. */
export function classifyMemory(text: string): MemoryTopic {
  for (const [topic, re] of RULES) if (re.test(text)) return topic;
  return "other";
}
