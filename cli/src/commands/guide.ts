import type { Args } from "../args.js";
import { CliError } from "../errors.js";
import { nextLine } from "../next.js";
import { findPlaybook, topicList, TOPIC_NAMES } from "../playbooks.js";
import type { Out } from "../types.js";

/** `guide [topic]`: the short playbook for one situation, or the list of them. */
export async function guide(a: Args): Promise<Out> {
  const topic = a.pos[0];
  if (!topic) {
    return {
      data: { topics: TOPIC_NAMES },
      lines: ["Playbooks, one per situation:", ...topicList()],
      next: nextLine("guide_topics", {}),
    };
  }
  const p = findPlaybook(topic);
  if (!p) {
    throw new CliError(`There's no guide called ${topic}.`, `Pick one of: ${TOPIC_NAMES.join(", ")}.`, "unknown_topic");
  }
  return { data: { topic: p.topic, guide: p.lines.join("\n") }, lines: p.lines, next: p.next };
}
