# 17. Room posts as short cards

Owner request 2026-11-30: Room messages read as long paragraphs and are not polished.

## Today

Duck posts are free prose of 300 to 360 characters that cram lists into sentences ("Greenroom 1.11.0 is out. It brings
the new full-screen editor, separate voices and chat with each take, …"). Squeak's own lines are technical and noisy:
"set up a separate place to work: crash-reports-heresay", "left the separate work on heresay-updates", "Checking which
tools are available for this task". `room_posts` already stores `summary` and `full_body`.

## Decisions

- A Duck's Room post is a card: **headline** (≤ ~80 chars), **status** (Ready to try, Done, In progress, Blocked, Needs
  you), up to 4 short **points**, optional **For you** line (what a person needs to do).
- `post_to_room` takes fields (`headline`, `status`, `points[]`, `forYou`, optional `details`), not prose; RoomVoice
  checks each field. Model-written lines (finish, direct-chat trace from spec 16, hand-off summaries) produce the same
  shape. Mac and web draw it identically from the same fields.
- Stream set-up and leave lines and progress lines ("Checking which tools…") leave the Room; Streams show in the
  sidebar (spec 11) and progress on the Duck. The Room keeps only small Task-state lines (took it, blocked, done).
- The longer write-up opens from **Details** (stored as `full_body`), never inline.
- Before building: an HTML mock in `.context/` (cards, Task lines, trace lines, light and dark) for the owner's review;
  no app capture windows.

Example:

> **Greenroom 1.11.0 is out** · Ready to try
> • Full-screen editor
> • Separate voices, and chat with each take
> • Faster meeting video, bigger gallery on large screens
> • Recordings survive a crash
> **For you:** update from the app, or download from the website.

## Design

`RoomCard = { headline, status, points: string[≤4], forYou?, details? }` in `src/shared` (spec 03's shapes), stored in
`room_posts` (new `card` JSON column; `text` keeps a plain rendering for Telegram, Cliq and older readers). RoomVoice
`check(card)` per field. Old prose posts still render as text.

## Tests

`post_to_room` rejects prose-only and over-long fields with a rewrite reason; model-written lines parse into cards or
are regenerated once; stream and progress lines are not posted; Mac and web render the same card fixture; Details opens
`full_body`.
