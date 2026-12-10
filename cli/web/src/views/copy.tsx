import { useState } from "preact/hooks";

/** A visible one-tap Copy: the text is on the clipboard, and the button says so for a moment. */
export function CopyLine({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    setDone(true);
    setTimeout(() => setDone(false), 1800);
  };
  return (
    <div class="copyline">
      <code>{text}</code>
      <button class="primary" onClick={() => void copy()} aria-live="polite">
        {done ? "Copied" : label}
      </button>
    </div>
  );
}
