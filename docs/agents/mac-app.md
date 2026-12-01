# Mac app and surfaces

Read before touching `macos/`, the session timeline or control routes. Full detail: `macos/README.md`.

- **A `GET /native/sessions` row carries `chatStatus`** (`withBackground` in `src/native/host.ts`, `classify` in `src/shared/chat-status.ts`): `{ working, busy, needsYou?: { reason, since? }, recent }`, additive beside `needsYou`/`busy`/`helpersWorking` (unchanged; `status` is the native status string). `reason` may be `plan`; a Duckling that keeps the chat working counts as working. Not on the phone wire. The Mac reads it (see `HostSession.chatStatus` below).
- **An open Squeak chat's feed is the host's timeline, not a guess from rows.** `src/native/timeline.ts` /
  `timeline-log.ts`: one ordered event log per chat in `native.db` (`timeline_events`): `turn.started` (written
  synchronously when a send is accepted, before the agent starts; carries author, `clientNonce`, `queuedId`),
  `step.added/updated` (stable step ids: tool id or `<message id>:<block>`; api waits are one `wait-n` step),
  `reply.done`, `turn.ended`, `prompt.queued/dequeued`; `reply.delta` is ephemeral (offset-addressed, no seq).
  `GET /native/sessions/:id/timeline?since=|turns=&before=`, and `tl=<seq>` on the session stream adds `timeline`
  frames. The Mac's `TurnTimeline` (SqueakMacCore) is a pure reducer over it (idempotent by seq, gaps refetched
  with `since`, rows only grow, ended turns immutable, a press is a row reconciled by nonce); `TimelinePresentation`
  makes everything the screens read. Pond members get the same events as `timeline` thread events (host `seq`
  inside) and reduce them with `PondReplica`. Do not add another source of "the current turn" for these chats:
  the activity route and transcript reads are only for other sources and hosts without the route.
- **A running Duckling row shows live progress.** `DucklingTracker` (`src/native/ducklings.ts`) adds optional
  `currentStep` (a plain label, never raw tool input), `stepCount` and `lastUpdateAt` to a running subagent's
  `ducklings.items[]`, from the helper's own tool calls and `task_updated` descriptions; absent when the host sends none and once
  it ends. Mac: `DucklingProgress` (Policy/) words them and decides amber (over 60 s); `DucklingProgressRow` draws
  them under the Agent row, only the age in a `TimelineView`, steps from the detail route (ids are ordinals).
  Clicking its text opens `DucklingStepsView` in a read-only popover (title and model, steps, Stop for that one via
  `AppModel.stopDuckling`); `DucklingStepsPresentation` (Model/) holds the Stop button states.
- **A wait is not a Duckling.** `timerSeconds` (`src/native/ducklings.ts`) reads a background shell whose command only
  sleeps (`sleep 600`, `&& echo`, `; true`, in `bash -c`); `sleep 5 && npm test` is real work. Such an item stays a
  `shell` with optional `wait: { until }` (start + the sleep): never in `running`, `helpersKeepWorking`, the runner's
  `background.count` or the pond roster. Cancel is `POST /native/sessions/:id/ducklings/:taskId/stop`
  (`host.stopDuckling` -> the SDK's `stopTask` by the CLI task id; Claude only). Mac: `Duckling.wait`,
  `DucklingWords.waitText/waitLine`, `WaitLine` in the status line ("Waiting until 3:40 PM" + Cancel). The composer
  placeholder names the Duck (`ComposerPrompt.placeholder(duck:)`), the agent only for a chat with no Duck. Codex chats
  produce no Ducklings (the tracker reads Claude's tool rows), so a Codex `sleep` is an ordinary command item.
- **"What it's doing" reads the transcript, not the card.** `activity.ts`
  lists the current turn: Claude's thinking summaries (present because
  Conductor runs `--thinking-display summarized`), its notes between steps,
  and each tool call as a plain label — never the raw input. Claude writes
  each block of a message as its own entry under one message id, so blocks
  are keyed by tool id or content, not position (keying by position merged
  thinking, text and tool into one). A `<task-notification>` is a worker
  reporting in, part of the turn; any other user text starts a new one.
  Codex's reasoning is encrypted with an empty summary, so its feed is notes
  and commands. It is served on the token-gated
  `/control/session/<key>/activity`, since thinking is session content, and
  the window refreshes only the feed each poll so drafts and scroll survive.
- Squeak for Mac, the iPhone app and the daemon's other surfaces all read the same
  daemon: `127.0.0.1:8477/state` and the token-gated `/control/*` routes.
- **Squeak for Mac is native** (`macos/`, SwiftUI/AppKit, `LSUIElement` menu-bar
  accessory, macOS 14+, Swift 6, Sparkle 2). It reads `conductor.db` read-only
  itself, so the session list, history and activity work with the daemon down;
  sending, terminal sessions and every channel need the daemon. The Dock icon
  appears only while the conversation window, Settings or Welcome is open.
  Cmd-Q closes its windows, "Quit Squeak" in the menu really quits. Its cache is
  one encrypted file in `Application Support/Squeak Mac/`, key in a 0600 file
  beside it, not the Keychain.
  The release is signed with the Apple Development identity (`build-app.sh`, same lookup as Squeak Hands, so the Input Monitoring grant for the double-tap Quick message shortcut survives updates; ad hoc with a warning if none), not notarized. Full detail, status and what is
  still untested: `macos/README.md`.
- **Control routes are token-gated and carry no CORS header.**
  `/control/session/<id>/message` and `/reply` on the ingress let the Mac app
  read a chat's full message and answer it through the same `ConductorReplier`
  as Telegram. Any web page can reach 127.0.0.1, so unlike `/state` these must
  never be readable or callable from a browser. `/state` sends no CORS header either (removed; only the retired Electron duck's `file://` page needed it), so a web page cannot read it; a regression test pins that.
- **Capturing the native app:** `SQUEAK_MAC_CAPTURE=<prefix>` opens the window,
  saves screenshots and quits, with its own temp cache and key. Add
  `SQUEAK_MAC_DEMO=1` for fake data: no network, and no send ever reaches a chat.
  Never exercise a real send against a live chat without the owner. See the
  table of flags in `macos/README.md`.

## Pond pages (new layout)

The pond header's Dashboard | Room switch is the only switcher: no Room pill in the Duck row, and the row is not drawn
while nobody is open. Neither page has a side panel. The Dashboard (`PondDashboard.swift`) is the Pond's name, state line, avatars and role-drawn
buttons, then Needs you, Ducks (working first) and Latest in the Room; every decision (state line, buttons, menu, block
visibility, Ducks order, Needs you items) is in `PondDashboardPlan.swift` (SqueakMacCore). The bar no longer holds the Pond's
name. Both pages carry the Pond-scoped rail and work pane (`PondWorkScope`, `WorkPaneScope.pond`; the header and Duck row are
one shared view above the pages, `PondPageChrome`). Esc steps back one level (`EscapeRule`, `WindowEscape`). The sidebar's yellow badge comes from `PondForYou` (SqueakMacCore). Room messages are bubbles (`RoomBubblePlan`), moments compact lines (`RoomMoment`); fold rows come from
`RoomFold`. Senders are Duck names, resolved by the host (`Room.senderName`).

- Cursors: the hand comes from shared styles. Use `.buttonStyle(.squeakPlain)` (never `.plain`), `.clickable { }` (never `onTapGesture`), and apply `pointerHand(isEnabled)` in every custom ButtonStyle. `CursorRuleTests` scans the source and fails otherwise (docs/specs/14-cursors.md).
- The composer's `/` list is the daemon's: `GET /native/sessions/<id>/commands` (Squeak's `/compact` first, then skills and plugin commands). The Mac draws it; it does not scan disk or read init `slash_commands`.
- `PondCan` is built only from the daemon's verdicts (`me.can`); an unknown role decodes as `.viewer`. Views take one `PondChrome` from `PondsModel.chrome(key:)` (summary fields, plus `me.can`/role once the Pond page is read; until then verdict-gated controls draw disabled) and never build a `PondCan` or default a role to Owner.
- No older-daemon fallbacks in Ponds and Room (06.6a). What the daemon always sends (`src/flotilla/always-sent.test.ts`) is required: a Pond row's name, role, counts, `status`, `statusLine`, `endOffer`; a Pond page's `me` with `me.can`; a Duck's `open` and `chatStatus`; the dashboard `counts` (`open`/`closed`); a send answer's `state`. A row missing one fails to decode (the list drops that row, never the list). The Mac makes no end-offer words, status sentences, offline sentence or role-derived verdicts of its own. Optional fields stay lenient only where the daemon omits them on purpose (`gitRemote`, `projectId`, `connection` for a Pond only on this Mac, `duckCounts`, `RoomThread.chatStatus` on a Member's page). `PondModelsTests` pins it; hand-written test JSON goes through `PondRowJSON`. The app-embedded daemon is never older than the app (`DaemonInstaller` updates it at launch, never downgrades), except a dev checkout, an external daemon on the port, a rolled-back update and a daemon held back while a chat works; those are not supported for these shapes.
- **Engine finishing an update**: when a Ponds or Room read fails to decode (`NativeHostError.badResponse`) and `EngineUpdateState.of(facts:hostRestartPending:)` (`Daemon/EngineUpdateState.swift`; `DaemonFacts` bundled build newer than installed and not rolled back, or the persisted `EngineCatchUpStore` deferred host restart) says `.finishing`, the screens show the one muted line "Squeak's engine is finishing an update." instead of the error: `PondFreshness.engineUpdating` (set per pond in `PondsModel.load`) and `PondRoomModel.Phase.engineUpdating`. Any other failure, or a current engine, keeps today's behaviour. Facts are read only on that error path (`EngineUpdateState.calmLine(after:)`).
- **Ask the Owner (13.4a)** hangs off that same start control. `AskOwner` (`Ponds/AskOwner.swift`) offers `PondChrome.Start.askOwner(label: "Ask Sibhi")`
  only for a refused action the daemon lists in `me.askable` (`PondCan.askable(_:)`; an Owner-only action offers none).
  The Dashboard's closed Start becomes `.ask` (popover: the daemon's reason + Ask, then the small `AskOwnerSheet`), and a Member's own open
  request in `requests` turns it into `.asked` ("Asked Sibhi · waiting" + Withdraw). The offline sentence ("Sibhi will see this when their Mac
  is back") is `connection.waiting`, decoded in `PondConnectionInfo`; never worded in the app. `PondsClient.askOwner/withdrawAsk` call `POST /native/ponds/:id/ask` and `/requests/:key/withdraw`.
- No older-daemon fallbacks in Channels, Policy, Timeline, Updates and the app views (06.6c). What `GET /control/voice` always sends (`voiceView`, `src/squeak/app.ts`) is required in `VoiceSettings` (except `menusByVoice`, still sent for 2.37.0 apps but neither required nor read since the voice cut, 05.21): `pin`, the `pause` key (null while not paused), `enabled`, `persona`, `hold`, `offerWaitingChat`, `favorites`, `workspaces`, `natural`, `chatModels`; inside `natural` the `engine`, `emotion`, `speed`, `engines` and `voices`; each engine's `label`, `summary`, `installed`, `emotion`, `voices`; each voice is `{ id, label }` (no bare strings). `AccountState.linked` and the hosted block's `state`, `signInUrl`, `webUrl` (`HostedCloud.view`) are required too. A body missing one is not read. Stays lenient only where the daemon omits on purpose: the add-on's PIN `policy`, `lastTest`, `newChatModel` (null), `readiness`, `askOwnDevices`/`avatarAt`/`keepHistoryInCloud` (only with an account or Squeak's cloud), the `hosted` block itself (404 on `/control/cloud` = the cloud is off). Comments say that real reason, never "older daemon". `NoOlderDaemonTests` scans every file under `macos/Sources` for the wording (06.6d). `HostSession.chatStatus` and `DaemonSession.chatStatus` are required; only `NativeSession.chatStatus` stays optional (the reply that creates, forks or hands off a chat carries none) and maps to `ChatStatus.unruled`. Voice test JSON goes through `VoiceJSON`.
- **The Owner answers from Needs you (13.4b)** replaces the old `starts` Approve/Decline list (`PondPendingStart`, `startApproval`,
  `PondsClient.approveStart/declineStart` are gone; the daemon's `starts/<id>/approve|decline` routes remain, unused here). An open request
  from someone else in `PondDetail.requests` (`AccessRequestRow.isAskedOfMe`, with `name`, `title`, `text`, `at`) is one Needs-you item
  (`PondDashboardNeedsYouItem.Kind.accessRequest`, `PondAccessRequestRow`): Allow once, "Always allow <name>" (in the app only) and Decline,
  which opens an optional one-line reason. Own asks read "Waiting for Sibhi" (`.accessWaiting`). `AccessRequestNotice` (Ponds/AskOwner.swift)
  builds the banner ("Asha asks to start a Duck") with actions Allow once, Decline, Open and never Always allow (`Notifier.postAccess`,
  category `squeak.access-request`, `Notifier.onAnswerAccess`); `PondsModel.details` posts one for each request new since the last read
  (a pond's first read posts none). Answers are `PondsClient.answerRequest` (`requests/<key>/allow-once|always-allow|decline`).
- Starting a Duck has one front door (spec 22, `docs/specs/22-start-a-duck.md`): `AppModel.openStart(pondKey:place:from:)`
  (`NewChatController.swift`). The Dashboard button, sidebar "+", New duck, Main row, `PondWorkspaces`, the centre "+",
  Back/Forward, ⌘N and the palette (which pick a Pond with `NewThreadTarget`, else New pond when there are none) and a
  plain-folder Pond's "+" all call it. It reads the Pond's `start` answer (`PondStartAnswer`, decoded on `PondSummary`;
  `PondSummary.startAnswer` falls back to `canStartHere` only for a row the list route did not decorate, e.g. the answer to create) and `PondStartDoor.open` (SqueakMacCore)
  builds the New duck page: Pond-wide, runs here or on the Owner's Mac, the daemon's defaults, a Stream only when the caller
  named one. A refusal is the daemon's sentence: under the Dashboard's start button (`PondsModel.startRefusals`, kept until the
  Pond starts again, never in `ponds.note`/`native.note`), or on the New duck page's error line with Start off. Never add a
  second decision of may/where/which Mac in a view. A 201 with `warning` is a success (the Duck opens; the warning is only
  logged). `StartAnswerTests` runs the shared fixture `src/native/fixtures/start-answers.json` through it, and `StartListFixtureTests` decodes the daemon's real list rows (`Fixtures/ponds/start-list-*.json`, written by the daemon test in `src/flotilla/mount.test.ts`, never by hand). With `ducksOwnBranch` on, `PondStartDoor.open` has no place logic: a named Stream (a Stream's own "+", `openNewThread(projectId:workspaceId:)`, now `openStart(pondKey:place:)`; its place line shows that Stream) or Pond-wide (`PondThreadContext.pondWide`: no place line, nothing sent). `NewChatIn` keeps only what flag-off needs (`placeLine`, `defaultChoice`, the Main/stream picker and busy-Main offer); it has no ducks case.
- `HostSession.chatStatus` (`Policy/ChatStatus.swift`) is the daemon's one status rule, decoded from the row (native `/native/sessions` and `/state`; always sent on `/state`, so `DaemonSession` fails to decode without it; a row the host did not rule on (a just-created chat) is `ChatStatus.unruled`, which draws as not working, no mark, not needing you; an unknown reason reads `.question`). Core reads it and derives nothing: `ChatMark.of`, `NeedsYouReason`/`HostSession.needsYouReason`, `NeedsYou.failureCounts`, `SessionOrdering.isActive`, `ClaudeActivity.of` (with the host's `onlyDucklings`), `StatusRollup.counting` (a count over rows, the daemon's own rollup word where the Mac reads one). The native row has no asks/looping input yet, so `NativeAdapter.map` carries `question`/`looping` over from the `/state` row's `chatStatus`. `OptimisticWork.overlay` (Send reads working at once) writes a working `chatStatus` until the daemon's next row; a stream status event nudges the broker instead of rewriting the row. Rule tests decode `Fixtures/native/status-*.json` (`StatusFixture`), written by `src/native/status-fixtures.test.ts` (fails on drift; regenerate with `UPDATE_FIXTURES=1`). `AppModel*` reads `ChatReads.swift` (`isWorkingNow`, `waitsOnPerson`, `isBlockedOnAsk`, `hasRecentReply`, `OptimisticWork.isWorking`; app glue `effectiveWorking`; gates (send-vs-queue via `SendDecision.midTurn`, the step feed) read `isTurnInFlight`/`effectiveTurnInFlight` (`chatStatus.busy`, true for a stalled or looping turn) while `isWorkingNow` only draws the glyph and word; `TurnInFlightGateScanTests` fails when a gate view file reads `isWorkingNow`/`effectiveWorking` outside its drawing allowlist). `ChatStatusScanTests` fails on any view comparing a chat's state (allowlist empty since 01.7e). Ponds, Room and WorkPane views hold no allowlist (a second scan): a Duck draws `PondDuck.chatStatus` (the daemon's `ChatRollup` on the Duck route, a `StatusRollup`), so `activity`, `needsYou`, `RosterDuck.presence` and `waitsOnPerson` read it, never its `state` word; a local chat's `PondThreadState` reads its `chatStatus`; `PondThreadState.word` replaces the old `SessionState` map. A Task's or a Pond thread's own `state` is not chat status.
- The stall strip (01.11): `StallStrip` (`Policy/StallStrip.swift`) words "No progress for N min" and picks the buttons; `StuckCard` draws it under the chat for any chat whose `chatStatus.needsYou.reason` is `stalled`, a Duckling-only stall too (it no longer hides while Ducklings are present). Stop is the chat's stop; Keep waiting (Squeak chats only) is `NativeHostClient.keepWaiting` -> `POST /native/sessions/<id>/keep-waiting` (01.10b). The native row carries no stall start, so the age reads 3 min until the legacy `stalled.since` says more. Needs you already counts it as "Stopped responding" (`WaitingKind.stalled`). The Duckling row keeps its amber "last update" (23.6); the strip is the one action. Tests: `StallStripTests`.
- The sidebar, workbench centre, Home and command palette read `chatStatus` (01.7b). There is no chat Pin to top (the stored `pinned` set is dropped on launch); a stream still pins (`WorkspacePins`, the P shortcut). `ChatPinRemovedTests` pins both.
- The popup, quick composer, chat history list and thread panel read `chatStatus` too (01.7c): `ChatHistoryRow.mark` (a `ChatMark`, not a state) drives the history glyph and the bold of an unread chat.
- The chat view, composer and cards read the status too (01.7e): `SessionDetailView` uses `effectiveWorking` and `HostSession.drawnState(working:)` (Core, from `chatStatus`) for the timeline and dock; `effectiveState`/`liveState` are gone.
- **Core names the host, not Conductor (06.2).** `HostSession`/`DaemonSession` carry `hostSessionId`, `hostWorkspaceId`, `hostWaiting` (were `conductor*`), `DaemonState.hostWorkspaces`, `HostSession.showsHostBadge`, `ChatPolling.pollsExtras(hasHostId:)`, `pendingAsk`/`answer`/`chatExtras(hostSessionId:)`. `DaemonSession`/`DaemonState` decode the new JSON key first, then the old `conductor*` key for one release (the daemon still emits the old ones). The add-on's own names (`Addons/Conductor`, `ConductorDatabase`, provider `"conductor"`) stay.
- **Conductor specials left Core (06.4a).** No identifier in `SqueakMacCore` names the product; `CoreNamesTests` scans it (strings and comments are data, so the user-visible words and `provider == "conductor"` stay). Renames: `ConductorLinkReading`/`ConductorLinkAddon`/`conductorLink`/`hasConductorLink` -> `HostLinkReading`/`HostLinkAddon`/`hostLink`/`hasHostLink`; `conductorInstalled`/`conductorSkipped` -> `hostInstalled`/`hostSkipped`; `SetupAction.setUpConductor`/`skipConductor` -> `setUpHost`/`skipHost`; `SessionSource.conductor`, `SettingsSection.conductor`, `SetupStepID.conductor` -> `.host`/`.hostLink`/`.hostLink`; `Tip.replyIntoConductor` -> `.replyIntoHost`; `AgentDetection.conductor` -> `hostApp`; `NewPage.conductorThread` -> `.hostThread`; `NewEntry.conductorWorkspacePlus(id)` -> `.placeKind(.hostWorkspace(id))`; `placeLine(conductorWorkspace:)` -> `hostWorkspace:`; `UninstallResult.restartConductor` -> `restartHost`. Stored and wire values are unchanged: those enums keep their old raw values (`"conductor"`, `"replyIntoConductor"`), the uninstall JSON key stays `restartConductor`, the `setupConductorSkipped` default stays. A new Core identifier with the product name fails the scan; add an allowlist entry only with a reason.
- **Views name the place kind and the host (06.4b).** No identifier in `macos/Sources/SqueakMac` names the product; `AppViewNamesTests` scans it (and rejects `conductorWorkspace`), same rules as `CoreNamesTests`: strings and comments are data. Renames: `ConductorMarker` -> `HostMarker`, the sidebar row's and `ThreadDuckView`'s `conductor` flag -> `hostBadge`, `conductorHere` -> `hostHere`. The views already used `.placeKind(.hostWorkspace(id))` and `hostWorkspace:` from 06.4a. The allowlist is empty; add to it only with a reason.
- Duck roles (22.8, `DuckRoles.swift` in SqueakMacCore, chip in `NewThreadComposer.roleChip`): the New duck composer loads the
  Pond's roles (`NativeHostClient.roles(projectId:)`, `GET /native/projects/<id>/roles`; the files the daemon skipped are not
  shown here) and draws one chip first on the chip row, before the model chip: "Role: None", then "Reviewer · Sonnet". No
  roles (or a Duck on the Owner's Mac), no chip. The menu is "None (any work)", the Pond's roles, then "Yours"; each row is
  the name, one line, and a muted "Model · effort". The decision lives in `NativeNewChatForm.choose(role:)` (a role sets the
  model and effort; picking a model by hand keeps the role, `modelPickedAfterRole`; None frees it); the role's model is the
  daemon's (`DuckRoleModel` only mirrors `resolveModel`). The start request carries `role` and, after a hand pick,
  `modelPicked: true`. No role editor, no "New role" button. `DuckRolesTests` covers it, with a scan that the chip comes first.
- Notices (01.8): the Mac decides no banner. `Broker.newNotices` posts one `NotificationEvent` per new id in `/state.notices` (`HostAdapter.notices()`, `DaemonAdapter` only), worded by `Broker.event(for:session:at:)`; `NotificationPolicy.detect` is gone. Quiet when the daemon is down, when `/state` has no `notices` (never a fallback detector), and for notices with no `at` or older than the broker's start (no replay on launch). `BrokerNoticeTests`.
- Front chat (01.5b): `AppModel.syncFocus` posts `NativeHostClient.setFocus` (`POST /native/focus {sessionId|null}`) when the front Squeak chat changes, on app resign (nil) and every 25 s while one is in front; the host (`src/native/focus.ts`) forgets it after 60 s and the daemon drops notices for that chat. Best effort; a 404 is harmless.
- **Asks are buttons, Needs you is the host's order (13.8a).** `RoomAsk` decodes the host's `format` (`yesno|choices|text`) and `urgency` (`now|whenever`) leniently (an unknown word reads as nil; a host that sends no format reads from the options). `RoomAskPlan` (SqueakMacCore/Room) turns an ask into one button per option in the host's order (`yesno` is two, Yes filled; `choices` fills the recommended one; `text` is the plain reply box and never turns stray options into buttons). `AskCardView` (Room) and `PondNeedsYouRow` (Dashboard) draw them; both answer through `AppModel.answerAsk`. `RoomPage.needsYouOrder` (thread session ids and `access:<key>`) is kept on `RoomFeed.needsYouOrder`; `NeedsYouOrder.apply` lays the Dashboard's and the inspector's items in it, and an item the host did not list (a Task, a failed Duck) keeps its slot. The Mac never sorts by urgency or time. A `whenever` ask is drawn quieter (a "Whenever" tag, no amber triangle or edge) and `ChatStatus.NeedsYou.isQuiet` keeps it out of `attentionCount`; notices are the daemon's, which already skips `whenever`. The order refreshes with each Room page read, not on every `thread` frame; an ask that arrives between reads sits in its default place until the next read.
- Words (05.1): `Words.swift` (Core, `Policy/`) and `src/shared/words.ts` word counts (`count`, `noun`), spans (`span`), relative times (`ago` "5m ago", `agoLong` "2 h 5 min ago", `shortAge` "2w", nil from 8 weeks), Duck status lines (`duckStatusLine`: "Working · 3 of 5", "Waiting on you", "Hit an error · 5m ago", "Closed 3d ago") and Pad lines (`pads`: "3 Pads", long "3 Lily Pads", never "artboard", per GLOSSARY.md). The Mac's wording wins where the web differed. Both read no clock (callers pass seconds). Adopted (05.2): People/last-seen/invite lines, Room Duck lines, `ShortRelativeTime`, `RelativeAge` and the web People/Settings/invitation lines call Words; `WordsAdoptionTests` fails on any other `static func ago/span` (its `kept` list says why DucklingProgress, QuickContext and CallHold differ). Still own: the web `age` (calendar days, weekday, date), `NewPages` 30d/mo, `UsageFormat.asOf` (hours/days words), `RoomFeed.relativeTime` and `NativeChatLogic.shortAge` (45 s rule, no "yesterday"), PondPeople "3 days ago" invites, DateFormatter dates. `Fixtures/words/words.json` is written by `npx tsx scripts/make-words-fixture.ts` (never by hand; `words.test.ts` fails when stale) and `WordsTests` runs every case through Swift: change a word on one side, regenerate, fix the other.
- Closed Ducks keep their name (08.4a): `RosterDuck.heading` is the name for a Closed Duck (the host's `heading` and the chat title do not override it); only a nameless import falls back to its chat title, else "Untitled chat". `closedHeading` is gone. Header Ducks stay Open only. The @ picker (`RoomThread.heading`) still types a Closed Duck by its chat title.
- Duck tabs come from the daemon (08.3a, ADR 0007): a Pond's Duck tabs are its Open Ducks (`RoomRoster.roster(...).open`, the
  roster's order, newest first), never a stored list. `TabStore` holds file, artifact and item tabs only: it ignores `.duck`
  on open and select, never saves one, and drops a saved `.duck` entry (and `current`/`preview`) when it restores an old
  `tabs.pond.<id>` key. The old per-name `streamTabs` and `tabs.legacy.*` keys are no longer read (`adoptLegacy`,
  `adoptDucks`, `migrate` are gone). `AppModel.openDuckIds(pond:)` is the one read (the roster, less `TabStore.hiddenDucks`);
  `streamThreads`, `hasDuckTab` and `resumableOpenChat` use it, and the classic strip starts the roster poll. Closing or
  reopening a Duck tab is the Duck's open flag (08.3b): the strip's close, the tab and sidebar menus (Close / Bring back),
  ⌘W and the roster's Reopen all end in `NativeHostClient.setDuckOpen(duckId, open:)` (`POST /native/ducks/<id>/state`),
  decided by `DuckTabPolicy.setOpen` (SqueakMacCore). `RoomClient.setOpen(duckId:)` and `DuckClient.perform(.setOpen)` call the same
  method. Only the Host Mac sends it (`duckHostRef` is nil on a joined Pond): there the close is local (`TabStore.closeDuck`,
  memory only, forgotten by `reconcileDucks` once the roster stops listing it Open) and the Duck's flag stays. A refused
  close shows the tab again (`TabStore.showDuck`). Duck tabs no longer touch `closedChatTabs` (`WorkbenchPrefs` keeps it for
  chats no Duck owns); ⇧⌘T does not reopen Ducks, bring one back from its menu or the roster. The new-layout strip (`PondWorkspaceStrip`) already drew Ducks from the roster.
- Closed Ducks in the @ picker (cd/mac-picker-closed-names): `RoomThread.heading` is the Duck's name, open or closed, so the picker row and the inserted `@token` read the name (the daemon's `duckMentionTokens` matches the name for every Duck and the chat title only for a Closed one). A nameless import falls back to its chat title, else "Untitled chat". Typing a Closed Duck's chat title no longer finds it in the picker (the title still wakes it if typed by hand).
