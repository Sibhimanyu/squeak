import { describe, expect, it } from "vitest";

import { markdownToTelegramHtml, splitMarkdown } from "./tg-format.js";
import { normalizeTelegramCommand } from "./telegram-command.js";

describe("markdownToTelegramHtml", () => {
  it("renders bold, italic and strikethrough", () => {
    expect(markdownToTelegramHtml("**b** and *i* and ~~s~~")).toBe("<b>b</b> and <i>i</i> and <s>s</s>");
  });

  it("does not italicise underscores inside a word", () => {
    expect(markdownToTelegramHtml("snake_case_name stays")).toBe("snake_case_name stays");
  });

  it("escapes markup characters inside inline code", () => {
    expect(markdownToTelegramHtml("`if (a<b) { x(); }`")).toBe("<code>if (a&lt;b) { x(); }</code>");
  });

  it("keeps a fenced block intact and tags its language", () => {
    const out = markdownToTelegramHtml("```swift\nlet a = b < c && d\n```");
    expect(out).toBe('<pre><code class="language-swift">let a = b &lt; c &amp;&amp; d</code></pre>');
  });

  it("converts bullets, quotes and links", () => {
    expect(markdownToTelegramHtml("- one\n- two")).toBe("• one\n• two");
    expect(markdownToTelegramHtml("> quoted")).toBe("<blockquote>quoted</blockquote>");
    expect(markdownToTelegramHtml("[t](https://example.com)")).toBe('<a href="https://example.com">t</a>');
  });
});

describe("splitMarkdown", () => {
  const max = 200;
  const fenceCount = (chunk: string): number => (chunk.match(/```/g) ?? []).length;

  it("loses no content when splitting prose", () => {
    const text = Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n");
    const rejoined = splitMarkdown(text, max).join("\n");
    expect(rejoined.replace(/\s+/g, " ")).toBe(text.replace(/\s+/g, " "));
  });

  it("closes and reopens a fence that is longer than the limit", () => {
    const text = "intro\n\n```js\n" + "const x = 1;\n".repeat(80) + "```\n\ntail";
    const chunks = splitMarkdown(text, max);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(max);
      // Balanced fences keep every chunk renderable on its own.
      expect(fenceCount(chunk) % 2).toBe(0);
    }
    expect(chunks[1]).toMatch(/^```js/);
  });
});

describe("normalizeTelegramCommand", () => {
  it("strips bot mentions and trailing arguments", () => {
    expect(normalizeTelegramCommand("/stop@conductor_coding_bot please")).toBe("/stop");
  });
});
