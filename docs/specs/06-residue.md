# 06. Residue: names and paths left from earlier designs

Theme 6, independent quick wins. Decided 2026-11-30.

- `conductor*` names leave the core model: `hostSessionId` and neutral names in `fleet/`, `native/`, Mac core;
  the phone wire keeps `conductorSessionId`/`conductorWorkspaceId` as aliases until iPhone's next release. Conductor
  wording comes only from the add-on's `rules.label`; core help text says "a chat".
- Add-on-only code moves into `addons/conductor/`: `utils/workspace-priority.ts`, `utils/branch-name.ts`,
  `ClaudeCodeAdapter`; external-session features (Terminal replier, Cowork, process liveness) behind the add-on seam.
  Conductor specials leave `HostSession` and core Mac views (the composer asks for a place kind, not a workspace).
  A test lists every `src/` module add-ons import and fails on a new one.
- Firebase leaves Ponds and cloud code (`legacyRelay`, `location: unknown`, wording, branches); the phone channel and
  Cliq stay on Realtime Database for now.
- The Mac drops every "older daemon" fallback (~177 mentions) and `NativeStatus` legacy normalisation.
- Removed: Pin to top; QR/code pairing; `caps`; old invite aliases; `client/` residue; `ROOM_READ_KINDS`; the shared
  `CLIQ_KEY` on 2027-03-01; the temporary `/token` forward once no Mac needs it.
- Migrations: one-shot migrations, `session_ducks`, `SQUEAK_CLEAN_START` and the `repair` plan go one Mac release after
  the release that ran them, guarded by `host_migrations`.
- The Home Assistant voice "addon" constants and `src/voice/addon-*` are renamed "gateway", so "add-on" means `addons/`.
- `api-wait.ts`: kept or removed after checking its trigger rate in the logs.
