# 07. Small shared pieces

Theme 7, independent quick wins. Decided 2026-11-30.

- `writeJsonAtomic(file, value, mode)` and `readJson(file, schema)` in `src/utils/`, replacing ~30 hand-written
  temp-then-rename blocks (8 in fleet, 9 voice stores, 13 Mac-voice blocks).
- `Quota` (see 02) replacing four rate limiters.
- One injected `Git` (`run(cwd, args, { timeout })`, uniform errors) replacing ~10 private wrappers; one `pondOf(session)`
  by exact folder after `realpath`, never by name, replacing the two `projectOfSession`s and `projectIdOf`.
- One relative-time helper per language (inside 05's Words).
- Shared constants: speech rate, PIN tries and length, hold timings (`voice-constants.ts`); invite TTL; the "recent"
  window (01).
- One stop-word list and tokenizer for the decider and Tasks; one `cleanSummary`.

## Duck limits (owner report, 2026-11-30)

Report: a Duck was refused joining two existing Streams with "You created enough branches this hour; join one that
exists with open_stream." The hourly check (`LIMITS.streamsPerHour = 5`, `agent-tools.ts:483`) runs before Squeak knows
whether the call creates or joins (`agent-tools.ts:1435`), so joins are refused; the Duck retried 4 times in a second,
then set a 20-minute timer; the count is in memory only.

- Joining an existing Stream never counts against any limit.
- The hourly new-Stream limit goes; the real limits stay: 4 Streams per Duck, 24 per Pond ("leave one first").
- One module owns every limit a Duck can hit; each refusal says plainly what to do ("leave a Stream first", "wait
  until 3:40"); the same refusal twice in a row stops retries and tells the person in one line. Remaining per-hour
  limits (messages, starts, images) go through `Quota` (spec 02).
- Test: join after 5 creates succeeds; a 5th Stream for one Duck is refused with "leave one first"; a repeated refusal
  produces one person-facing line and no third retry.
