# 20. Heresay update (with the "go")

Owner 2026-11-30: apply when the specs go.

- Heresay Swift package 0.2.49 → 0.2.55 in `macos/Package.resolved` only (iPhone deferred; its pin stays). Users get the
  redesigned Report window (centred, native glass, category menu, Send ⌘Return, sent view, footer no longer cut off).
  Ships in the next Mac release. Own commit; `npx heresay check` clean.
- Refresh agent files: `npx -y heresay@latest connect --update` (skill 7 → 13), commit the listed files in their own
  commit.
- Not now (asked again later, never skipped): opening the panel beside Squeak's Report button; the Heresay mark in that
  button.
