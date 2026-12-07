# Squeak

Squeak is a Mac app where people and AI agents work together in shared spaces. Agents run only on people's Macs; the
cloud carries sign-in and sync.

## Language

**Pond**:
A shared space for one body of work (a workspace), backed by a folder on the Owner's Mac; a Git repository is optional.
It has one Room, any number of Ducks and, when it is a Git repository, any number of Streams.
_Avoid_: Project (in user-facing words)

**Stream**:
One line of work inside a Pond: a branch with its own working copy of the folder.
_Avoid_: Worktree (in user-facing words), workspace

**Room**:
A Pond's one group chat, where its people and its Ducks talk to each other. It is the Pond's record even when one person
works alone: every Milestone shows there.
_Avoid_: Channel, lobby, pond chat

**Milestone**:
A point in a Duck's work worth the Room's attention: a pull request merged, a release out, a question for a person, or a
step of its plan done. A Duck's other messages stay in its chat. What its Ducklings do counts as the Duck's. The
Milestones of one piece of work gather on one card in the Room; only a question for a person gets its own line.
_Avoid_: Update, status line, progress

**Duck**:
An AI agent teammate in a Pond that you chat with like a normal session, and that takes up Tasks in the Pond. A Duck is
either Open or Closed.
_Avoid_: Thread, bot, session (in user-facing words)

**Pin**:
A tab the person asked for ("Open as tab", or a ⌘-click) to keep a Duck's chat, Terminal, Memory, a Canvas, a diff or a file at
hand. Nothing opens as a tab by itself: a click zooms a Duck in the Room or opens the Stage. The strip shows only pins and does
not exist with none. Pinning does not change a Duck's Open or Closed state (ADR 0014).
_Avoid_: Tab (for something Squeak opened), favourite

**Closed**:
A Duck set Closed (Close, from its menu). It keeps its name, stays on the Room's roster and can still be given work, which opens
it again. Nothing closes on a timer, and pinning or unpinning its chat does not change it (ADR 0007, amended by ADR 0014).
_Avoid_: Archived, dead, off duty

**Canvas** (Beta):
A Pond's visual workspace that Ducks build: designs, web pages and live previews, laid out as Pads, exported to any
format. People change it by asking a Duck.
_Avoid_: Studio, deck, poster (as kinds)

**Pad** (Lily Pad):
One frame of a Canvas, of any size: a design, a web page at one viewport, or a live preview. "Pad" in short UI, "Lily
Pad" in longer text; its icon is a lily pad.
_Avoid_: Artboard, slide, page (in user-facing words)

**Task**:
A piece of work agreed in a Room that a Duck takes up and carries to done.
_Avoid_: Job, assignment, ticket, egg (as the only label)

**Memory**:
A Pond's shared memory: short, lasting things its Ducks have learned and things people asked them to remember, read by
every Duck that takes a Task.
_Avoid_: Notebook (old name), notes, lessons

**Board**:
A Pond's live list of what each Duck is on and where it works (its Stream and paths), read when a Task is routed.
_Avoid_: Blackboard, status board, coordinator

**Duckling**:
A short-lived subagent a Duck spawns to do part of its work.
_Avoid_: Subagent (in user-facing words), child

**Member**:
A person, identified by their account, who joined a Pond from an email invite. Roles: Owner, Member (posts in the Room and makes Tasks; what else is the Pond policy's) and Viewer (reads only).
_Avoid_: Guest, collaborator, user, device

**Owner**:
The Member whose Mac holds the Pond's folder and runs its Ducks.
_Avoid_: Host, admin

**Host Mac**:
The Owner's Mac for a Pond: the one that holds its folder, runs its Ducks and answers what each person may do. A code
term; people see "the Owner's Mac".
_Avoid_: Owner (when you mean the machine), server

**Pond policy**:
The two settings the Owner sets for what Members may do with Ducks, with per-person overrides. `reachDucks`: Members talk to Ducks in the Room (the default) or directly. `startDucks`: the Room's decider starts Ducks for them (the default) or a Member starts them. Anyone refused can ask the Owner (Allow once, Always allow, Decline). Approving edits, shell and pushes, and Stop, are never in it: they stay the Owner's.
_Avoid_: Switches, presets

## Code modules

Code terms (never user-facing), each the one module that owns its rule.

**DuckOpener** (Mac Core):
Opens a Duck from any click: decides, goes to its Pond, waits for the Room page to mount, decides again and zooms. The
only way a Duck is shown.
_Avoid_: openChat, zoom helper

**RoomSession** (Mac Core):
One Pond Room's reads on the Mac: first load with retry, catch-up, older pages, the live stream.
_Avoid_: PondRoomModel (now view state only)

**ChatView** (Mac Core):
The one observable per followed chat that every place showing it reads; claimed per place through ChatFollowers.
_Avoid_: native slot, NativeChatModel (now cross-chat state only)

**composeNative** (daemon):
The one place the native daemon's graph is built, in dependency order: `main.ts` and every test call it, and `NativeServer` receives the result. Flotilla is its one optional dependency; overrides swap true externals only.
_Avoid_: the server's default graph, a thin test graph

**RoomView** (daemon):
What is in a Pond's Room, answered once: the feed rule (absorbed posts and Squeak's lines never show) and the settled-card
window, read by the page, moments, away, the live push and the Member publish.
_Avoid_: feedRows, a caller's own window

**WorkUnits** (daemon):
Which posts belong to which work card: the one writer of cards and absorb links (through TaskBook), driven live and by
the boot back-fill with the same rule.
_Avoid_: absorbDuckPost, card migration (as the owner of the rule)

**WorkCards** (daemon):
The work-card projection: a Task and its facts to a versioned card, with "settled" defined once and sent to clients.
_Avoid_: cardOf, item (as the projection)

**WorkState** (daemon):
The one module that decides the state of every Task (queued, working, needs you, done, failed, dropped) and whether each
Duck is working. Fed only by facts (turns, steps, the host's Duckling list, asks and approvals, routing, a person's
actions) through `apply`; every surface reads it (ADR 0016). A Task is done only when its turn ended and every Duckling
finished.
_Avoid_: task lifecycle, cardStatus, classifyChat (as owners of state)

**TurnOrigin** (daemon, shared):
Where a turn came from: a Room Task, a thread, an @mention, a hand-off, outside work, or the agent's own. Required on every
send; one policy inside WorkState says what each origin may produce (a thread turn produces only thread entries).
_Avoid_: fromOutside, mirrorDirect, the `ot:` prefix, `room`/`fromRoom` flags (as the rule)

**Projection** (code):
A surface's view of WorkState or Attention, computed and never stored or decided on its own: the Room card, the thread,
Tasks lanes, moments, rollups, the Dashboard, the phone and web shapes.
_Avoid_: producer, derived state

**Attention** (daemon; Mac Core draws it):
The one read model for unread, seen, needs-you counts, the "new" divider and the one mark per Pond row, per Pond, thread
and chat. On screen means read; the Mac reports what is on screen and counts nothing.
_Avoid_: RoomUnreadStore, forYou, PondRowMark (as owners of counts)

**Outcome**:
How a finished Task went, on its card: one sentence, at most four bullets, chips. Replaces the Squeak-written summary post.
_Avoid_: finish line, summary post
