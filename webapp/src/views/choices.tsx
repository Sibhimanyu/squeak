// The answer buttons of a question (spec 13): one button per option, in the order the Pond sent them, the agent's recommended
// one the single primary. A yes/no ask is two options (Yes, No); an ask with none is the plain reply box, drawn by the caller.
// What is sent is the option's exact label: an answer matches the label, so it is never edited.

import { useState } from "preact/hooks";
import { letter } from "../pond/derive.js";
import type { SendResult } from "../pond/session.js";
import { FAILED_SEND } from "./parts.js";

export function ChoiceButtons(props: {
  options: readonly string[];
  recommended?: number | undefined;
  /** `list`: lettered rows under the Duck's question; `inline`: compact buttons on a Needs-you card. */
  variant: "list" | "inline";
  answer: (answer: string) => Promise<SendResult>;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const choose = async (option: string): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    const result = await props.answer(option);
    setBusy(false);
    if (result !== "sent") setFailed(true);
  };
  const failure = failed ? (
    <p class="failure-line" role="alert">
      {FAILED_SEND}
    </p>
  ) : null;
  if (props.variant === "inline") {
    return (
      <span class="acts choices" data-choices>
        {props.options.map((option, i) => (
          <button
            key={i}
            type="button"
            class={i === props.recommended ? "primary" : "outline"}
            data-recommended={i === props.recommended ? "" : undefined}
            disabled={busy}
            onClick={() => void choose(option)}
          >
            {option}
          </button>
        ))}
        {failure}
      </span>
    );
  }
  return (
    <>
      <ol class="options" data-choices>
        {props.options.map((option, i) => (
          <li key={i}>
            <button
              type="button"
              class={i === props.recommended ? "option recommended" : "option"}
              data-recommended={i === props.recommended ? "" : undefined}
              disabled={busy}
              onClick={() => void choose(option)}
            >
              <span class="letter">{letter(i)}</span>
              <span>{option}</span>
            </button>
          </li>
        ))}
      </ol>
      {failure}
    </>
  );
}
