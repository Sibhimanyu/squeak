# Changelog

## 2.56.0

**Squeak for Mac now runs without the cloud.**

- **Off for now:** sign-in, sharing Ponds with Members, the phone and web channel, history uploads and Cliq are switched off.
- **Works as before:** local Ducks, chats, the Room, Tasks and Telegram.

## 2.55.0

**Cliq never drops a message, and it mirrors the Room both ways.**

- **Nothing lost:** every message from Cliq is saved before it's shown. Anything Squeak can't place shows in the Cliq popout's Diagnostics with the reason, and messages missed while your Mac was off are fetched back from Cliq's history.
- **The right place every time:** replying to a message in Cliq puts your reply in that message's Room thread. Edits made in the Room show in Cliq as "Edited:" in the thread.
- **Thread with a Duck:** a Duck's own conversation with you is mirrored to Cliq as its own thread.
- **Same buttons everywhere:** a Task's buttons in Cliq and on the Mac (Approve, Change and the rest) come from one list, so they always match.
- **Fix that fixes:** the Cliq popout's Fix button reports exactly what's wrong and turns on threads for the channel.
- **One-time step:** re-paste the three Cliq handlers and reconnect once. The connection now also asks to delete messages and read chats.
- Files and reactions in Cliq aren't mirrored yet.

## 2.54.0

**The Room notices work from the whole conversation, and Cliq gets real buttons.**

- **Suggested Tasks:** the Room reads the conversation, not each message. It waits for a pause (or acts at once on a clear order), keeps one suggestion per conversation that updates as the talk goes on, and shows what the Duck will get ("Carries 5 messages from You and Ravi") and where it goes. Greetings, thread replies and @mentions never make a card. Saying "make it a task" takes up the open suggestion.
- **Cliq cards with buttons:** suggestions arrive with Go, New Duck and Drop. A changed suggestion replaces the old card. A Duck's questions and approvals come with a button per choice, Reply, or Allow and Deny, and the card shows who answered.
- **Ducks look like themselves in Cliq:** a Duck's lines carry its own name and picture in its Squeak colour. Work starts with "On it:", progress goes in its thread, and replying there reaches that Duck.
- **One colour per Duck everywhere:** the Room, threads, sidebar, Dashboard and archive all use the same colour. Your own posts from Cliq show as "You".
- **Cliq setup:** a one-task-per-screen wizard with a real connection check, a Cliq popout on each Pond's rail with a Fix button, new channels get the bot and threads automatically, and changing Cliq settings no longer needs a restart.
- **Fewer duplicates:** posts to Cliq go straight there, so a slow answer no longer causes a second copy.

## 2.53.0

**A guided Cliq setup, and Cliq that keeps up when you're away.**

- Setting up Room in Cliq is now a step-by-step wizard in Settings › Extensions › Zoho Cliq, replacing the old cards.
- Messages sent in Cliq while your Mac is off arrive in the Room when it's back, for up to 7 days, in order and with their original times.
- Messages going to Cliq wait in a queue when Cliq can't be reached, and never post twice.
- Fixed the generated Cliq webhook handler, which had an error that stopped Cliq from accepting it.

## 2.52.0

**The Room in Cliq, both ways.**

- Threads now work in both directions between a Pond's Room and its Cliq channel. Edits, deletes and mentions made in Cliq reach the Room.
- Your messages appear in Cliq as you. Other people's show as "Name · via Squeak".
- Teammates can link their own Cliq account with "Connect Squeak". Linked accounts are listed in Settings › Account.
- Tighter secrets: Squeak's logs mask keys and tokens, and Squeak's own Ducks can no longer read the Cliq keys.

## 2.51.0

**One card per piece of work, Streams you can see, and the Room in Cliq.**

- **Room:** every piece of work is one card that changes in place. It shows what the Duck is doing now and its ducklings, turns amber with buttons when a question or approval needs you, and folds to one outcome line when done ("Show more" for detail). There are no more "is working" rows or Squeak-written summaries. A Duck's work only counts as done when its ducklings are done too.
- **Threads:** a thread with a Duck stays a conversation. Saying "Hi" no longer creates a card, a summary or a badge.
- **Unread:** whatever is on screen counts as read. Each Pond shows at most one mark in the sidebar, "N new" marks only what arrived while you were away, and "Jump to latest" shows only when you're not at the bottom.
- **Quick send (double Control):** it sends to a Pond's Room, and typing @ reaches open Ducks and people. Attach your screen on purpose (⇧ for a region). Clicking a Squeak notification opens the same popup, with its question or approval answerable right there and "Open Room" always visible.
- **Streams:**
  - Each Stream has its own page, opened from the sidebar, the Dashboard or the new Streams tool on the toolbar. It shows the Stream's Ducks, changes and PR.
  - Finished Streams fold away, and "Clean up" removes their folders but keeps the branches.
  - The wrong "+96" Duck counts are fixed.
- **Folders:** new Ponds live in ~/squeak/<pond>/main, with Streams in ~/squeak/<pond>/streams.
- **Room in Cliq:** mirror a Pond's Room into a Zoho Cliq channel. Set it up in Settings › Extensions › Zoho Cliq.

## 2.50.2

**One model control, and a New duck page that behaves.**

- Starting or changing a Duck now has one control instead of three: a single "Balanced" pill. Its menu offers Best, Balanced, Save usage, Codex, and Custom, which opens right inside the menu with lead model, effort, who codes, who runs tests and "Ask before changes".
- Each Pond remembers its choice, including a change you make in the middle of a chat.
- The New duck page now has the Pond's colour at the top.
- Clicking the tabs or the toolbar tools while on the New duck page now takes you there.

## 2.50.1

**Smoother tops, popovers that fit, and compacting that reports back.**

- The Pond's colour fades smoothly from the top of the window on pinned tabs and the Stage, with no band under the tab strip.
- Popovers are always tall enough for what's inside and stay on screen. They all have the sidebar menu's soft rounded corners.
- Compacting a Duck chat always says how it went: "Compacting…", then "Compacted · 412k → 38k tokens", or "Couldn't compact" with the reason.

## 2.50.0

**Talk to a Duck in a thread; open its full chat in a tab.**

- In the Room, clicking a Duck, its card or its message, or pressing Reply, opens a thread with that Duck on the right. What you write there goes straight to that Duck. The zoom is gone.
- "Open Duck" in the thread, or a click from the Dashboard, sidebar, Search or a notification, opens the Duck's tab: the full chat with every tool and skill step.
- Hovering a Room message gives it a soft rounded highlight with Reply.
- The prompt box on a Canvas is the Room composer. The Room decides which Duck picks it up, and Memory, Terminal and Changes no longer have one.
- Every Canvas opens in the canvas view.
- Every expanded view has a visible "Open as tab" button, the Room's top gradient and a Pond-level breadcrumb ("heresay / Memory"). Esc goes back instead of leaving full screen.
- Memory is grouped by topic, one line per note, with new notes marked.
- Tasks shows what each Duck is doing right now, then three columns: Needs you (answer in place), Working and Done today.
- The chat drawer shows ⌘↑ and ⌘↓ instead of swipe hints.

## 2.49.1

**The Stage looks the way it was designed.**

- Figcraft designs sit on a dotted canvas with a Fit control. Pinch or ⌘+ and ⌘− to zoom.
- While a Duck edits a design, a "Bean is editing" pill shows it, and a label says the design is rendered by Figcraft and driven by that Duck.
- The prompt bar says what the Duck is doing in plain words: ready, waiting for your OK, "PR #214 is ready", or what it finished.
- Results show how many tests passed.
- "Artifacts" is now called Canvas everywhere.

## 2.49.0

**The Stage, finished: thumbnails grow into full view, and the chat rises out of the prompt bar.**

- Click a thumbnail or file on a card and it grows into the Stage. Esc shrinks it back onto the card.
- Drag the prompt bar up (or ⌘↑) and it grows into the Duck's chat in one motion, without losing what you were typing.
- The toolbar shows which kind of work is open.
- The Canvas popout is a grid of thumbnails grouped by Duck, plus the Shelf. The Files popout is a tree that stays a tree while you search.
- "Open as tab" works on card thumbnails, file chips, Canvas tiles and file rows.

## 2.48.1

**A readable Memory page and a proper Terminal.**

- Memory shows each note as a clean sentence with who wrote it, its branch and when, plus search and filters. Edit and delete appear when you hover a note.
- The Terminal opens your own shell without the "default shell is now zsh" notice, with a proper header and padding.
- "Ask a Duck about this" now appears only on files, Canvases and diffs, not on the Terminal or Memory.

## 2.48.0

**Opening a Duck is the card growing into its chat, and chats scroll smoothly.**

- Click a card or a Duck and the card grows in place into the Duck's chat, with the Room dimmed behind. Esc folds it back.
- The header shows the task, who asked, the steps so far, and whether the Duck is working, with everything else tucked under ⋯.
- The Duck's replies carry its name and avatar. Edits show their diff, and test runs show what passed.
- The composer reads "Steer Bean, or ask a question", with a "To Bean" chip. The model picker and approvals moved to ⋯.
- Long chats scroll smoothly: replies are prepared once instead of on every frame.
- Fixed a spinner that kept turning on idle chats.
- A chat that's slow to load shows its title and "Still loading…" with Retry, instead of a blank new chat.
- Members of a shared Pond can open a Duck's chat read-only and reply in the Room.
- Canvases, diffs and files open full view in the Stage, with the Duck's prompt bar at the bottom: watch the work while you steer. ⌘↑ opens the chat; Esc goes back.
- Tabs are optional: "Open as tab" or ⌘-click pins a Duck, a Canvas, a diff or a tool. The tab strip shows only what you pinned.
- Every popover and menu shares one look. Toolbar popouts stay on screen and can expand to full size.
- Fixed a hang where a stuck helper process could hold up setup for half a minute.

## 2.47.0

**People you invite to a Pond now get the same Room you do.**

- Members see the full work cards, finished work as Duck messages, and the Shelf.
- Members can act from "While you were away": Allow right there, or jump to the card to answer.
- When a Member's decision is refused or fails, they see it within a second, with the reason, instead of nothing.
- Your Mac shares the chats of non-private Room Ducks with Members, read-only, for chats started after you first invited someone. Private Ducks never leave your Mac. (The Member view of those chats arrives in the next update.)
- Cards show real thumbnails, and file chips show lines added and removed.

## 2.46.0

**The Room reads like a conversation, and it's faster.**

- Finished work shows as the Duck's message, with what it did and a small "Done · PR #n" line, grouped like chat. Click it to open the Duck's chat.
- Work in progress keeps its live card.
- Old cards no longer show filler like "asked itself", "0 steps" or "Done in 0:00".
- The Room builds about 20 times faster and draws only the newest messages until you scroll up.
- Opening a Duck starts the zoom straight away, and the chat loads as it opens.
- Duck chats redraw less while a Duck is working.

## 2.45.0

**Under the hood: the Room and Duck chats are rebuilt on sturdier foundations, with fixes for missing cards.**

- Finished cards older than a day now show everywhere: "While you were away", Moments, and for Members of a shared Pond.
- Posts that became part of a card no longer show up again as plain messages for Members.
- Opening a Duck is one checked sequence. If the Room can't load, you get a note instead of a half-open chat.
- A Duck chat shown in more than one place stays live in each place.
- The Room loads through one path, so it never loads twice at once.
- Per-project settings ("ask before starting", the working-Duck limit) are now honoured everywhere.

## 2.44.0

**One place for every Duck: its chat opens inside the Room, wherever you click it.**

- Clicking a Duck anywhere (a Room card, the sidebar, the Dashboard, Search, a notification) takes you to its Pond's Room and opens its chat in place. Esc brings you back to the Room.
- Duck tabs are gone, along with "Open as tab", ⌘1-9 and ⇧⌘T. Canvas and artifact tabs stay, and ⌃Tab steps through them.
- The opened chat's header shows the context meter, Stream chips, branch and changes, and the ⋯ menu.
- Messages your Ducks posted to the Room, and old "finished" lines, are now finished cards named after their chat.
- The old "Duck update" rows and the "Done…" trace lines are gone from the Room.
- If a Duck's chat can't open here, a short note says why instead of opening something else.

## 2.43.2

**In the Room, a Duck always opens right where you are, and your old Duck updates are now cards.**

- Click any Duck in the Room (sidebar, avatar, name or People) and its chat opens in place, whether or not it has a card. Esc brings you back. "Open as tab" still opens it in a tab.
- The Room has no right-hand panel. People and Invite live under a People icon in the toolbar, and what the Ducks made is under the canvas icon.
- Old "Duck update" posts are now finished cards, one per piece of work, with the full text inside. Your messages are unchanged, and the database is backed up first.
- Finished cards stay in the Room at any age instead of turning back into plain posts after a day.

## 2.43.1

**Duck chats that are open in more than one place stay live, and Room cards keep proper names.**

- A chat shown in two places at once (behind the Room, zoomed from a card, docked) now stays live in every place. Closing one of them no longer freezes the others.
- A card for work started in a Duck's own chat is named after the chat, not after a one-word answer like "A".

## 2.43.0

**The Room is rebuilt around the work: ask a Duck and the request becomes a live card you can open into its chat.**

- Mention a Duck with work in the Room and your message becomes that Duck's work card. It shows the current step, the files it touched and how long it has been working, and it updates in place instead of adding messages.
- Questions, approvals, results and failures sit on the card with their buttons: answer, Allow once or Deny, Open PR, Ship it, Ask for changes, Retry. Anyone in the Pond can act, and the card shows who decided.
- Click a card to open it into the Duck's full chat right where it is; Esc closes it again. Finished work folds to one line with its outcome.
- "While you were away" at the top of the Room lists what finished and what needs you since you last looked.
- The composer shows who you're writing to, and offers to answer a Duck's open question as you type.
- Work started outside the Room gets a card too, so the Room shows everything happening in the Pond.
- The Room and Duck chats share one reading width. The channel header and the Messages and Threads tabs are gone.
- The right panel shows People and a Shelf of what the Ducks made. While a card is open it follows that Duck's changes, files and terminal.
- Duck rows in the sidebar say what each Duck is doing right now.
- The Board: a Task goes to the Duck already working on the same files, warns when two pieces of work overlap, and a plan can be split into several Tasks in one step.
- Canvas: designs, pages and live previews open in Pads, with Reload.
- Opening a chat no longer shows an empty page with only "Load earlier messages".

## 2.42.0

**The Room reads like a channel, Pond pages switch cleanly, and Squeak keeps one answer for who may start a Duck.**

- The Room is a channel now: a header with its name, people and Search; Messages and Threads tabs; full-width messages with follow-ups grouped under one name; Duck updates and Tasks inline; replies open in a thread panel beside the conversation.
- Switching between a Pond's Dashboard, Room and Ducks always shows the page you picked, and the way back goes where you came from.
- The old classic layout is gone; everyone gets the current one.
- Pond lists, the Dashboard and the Room do less work as they update, so busy Ponds stay responsive.
- Duck tabs follow the Duck: closing one closes it for everyone, and a Duck that wakes up comes back into the strip even if it woke seconds after you closed it.
- Chats keep up after a dropped connection or a quiet stream without losing messages, and request cards no longer go stale.
- Who may start a Duck, and on which Mac, is decided once: the Ponds list never offers a start the Pond then refuses, a Member without their own Mac is offered "ask the Owner's Mac", a refused request no longer uses up a start slot, and Viewers get the same answer everywhere.
- Resuming a Task that's already done is refused instead of reopening it.

## 2.41.0

**The tabbed menu bar popup is back, and Squeak is lighter on your Mac.**

- The menu bar popup is the tabbed layout again: search, New chat, then Chats, Usage and Controls tabs, with Open Squeak and Quick message at the bottom. There are no text boxes in it; Quick message opens the separate message window.
- The Pond Dashboard keeps its actions in one place and shows a simpler quiet state.
- Squeak does less work in the background: chats save faster, it checks less often while nothing is open, and it keeps only the two newest database backups.
- Your Mac talks to Squeak Cloud through one connection for its own chats and Ponds.

## 2.40.0

**A desk duck you can talk to, a new menu bar glance, and a Pond Dashboard that shows its Streams.**

- The menu bar opens one glance: what needs you first (answer right there), who is working by Pond, and Rooms with new messages and mentions. The ⋯ menu holds usage and controls.
- The floating duck has moods: it bobs when idle, paddles while Ducks work, hops with a count when something needs you, and flaps when a Duck finishes. It leans toward the pointer, squishes on click and wobbles when you drop it.
- Click the duck to open the same glance beside it. Drop a file on the duck to send it with a message, and a quick reply shows in a bubble next to it.
- The duck never takes focus, follows you across Spaces, and hides behind full-screen apps unless something needs you.
- Quick message is new: "To Poppy · StuTalk", @ to pick a Duck or a Pond's Room, offered context chips (selected text, the front window, a screenshot) that attach only when you click them, and "Sent to Poppy · working…" after you send. ⌘↩ sends and opens the chat.
- Every item tab (canvas, file, image, changes) has a composer docked at the bottom, addressed to the Duck that made it.
- A Needs you row opens the Duck's chat with the question pinned above the composer.
- Task cards show their milestones, on the Mac and on the web.
- The Pond Dashboard shows each Stream's branch, pull request and whether it is ahead or behind, offers to clean up copies whose work already landed, and marks done posts with their Stream and pull request.
- Streams list their Ducks, one row each, and open the Duck's current chat. Plain-folder Ponds fold like the rest.
- Duck tabs keep the order you opened them; an idle Duck can be closed and wakes when it needs you.
- People see when an offline member was last around.
- Pond buttons and menus follow the Pond's permissions exactly, on the Mac and the web.

## 2.39.1

**One status per Duck, Streams you can open, and a host that keeps up.**

- The Dashboard | Room switch works on the New duck page, and a Duck you start opens in its own tab.
- The Pond colour fades under the top bar, and chat text fades under the top row instead of being cut off.
- The context meter sits in the Duck's top row.
- Each Duck shows one status: a finished Duck with a duckling still working reads Ready, and a duckling that has gone quiet gets its own "no progress" line whose Stop stops the duckling.
- Keep waiting works.
- Double-click a Pond to unfold its Streams, and click a Stream to see the chats using it.
- Opening a Duck's chat from anywhere marks it Open.
- Old Room history shows as cards, and old Stream set-up and leave lines are hidden.
- Related steps gather on one Room card: a plan step finished, a pull request merged, a push or a release, even in a Pond with only you.
- In a Git Pond, only people allowed to run their own Ducks can read the code changes.
- A slow host no longer shows "Trouble connecting" or blocks sending, and a Pond with many new files no longer slows the whole host.

## 2.39.0

**Threads, plans you approve, and a Room that keeps up.**

- Reply in a thread: a side panel opens from any post, a "3 replies" line shows under it, and you can react with six emoji or the picker. Your own posts can be edited and deleted.
- Unread works: a "New" divider and count where you stopped reading, an unread count on each Pond in the sidebar, and mentions of you stand out.
- See who is in the Room and who is typing.
- ⌘F searches the Room's messages and Tasks; days get date dividers, and attachments show as chips.
- Ducks post to the Room as cards, and a Task's updates go into its thread instead of the main Room.
- Big or risky Tasks start with a plan: the Duck posts it and waits until you tap Approve plan.
- A Task that fails three times in a row comes to Needs you with the reason; any Task can be paused and resumed. Each Task has a folder of files its Ducks read and add to.
- Before a chat compacts or hands its Task on, the Duck leaves a handover note and saves lasting lessons to Memory. The Duck page shows how full its context is.
- Streams are listed under each Pond in the sidebar.
- Choose what notifies you (mentions, Needs you, your Tasks finishing) in Settings › Notifications.
- A message you retry is never sent twice.
- Members on the web get the same Room: threads, reactions, editing, presence, unread, and queued messages they can withdraw, edit or send now.
- Phone calls run on one shared line for both call paths.

## 2.38.0

**Ducks that keep their names, tools that pop out, and a clearer Room.**

- A Duck you close keeps its name and can still be given work: mention it and it comes back. Closing a Duck's tab closes the Duck, and a Closed Duck's question shows without opening it. Closed Ducks got their old names back.
- Files, Changes, Tasks, Memory and Terminal open as popouts from the rail; Expand turns one into a tab. Terminal keeps the same shell after you close and reopen it.
- PDFs and documents open in Squeak's own viewer as tabs (pages and zoom for PDFs, text for Word and RTF files).
- Notebook is now Memory: a list you add to, edit in place and delete with Undo. Ducks remember into it, and members can read it.
- The Room: a hover pill (Reply, Make task, Copy) that never moves rows; a steady colour per person and a You tag; mentions as chips; a loading state with Try again; "Sending…", "Waiting for <Owner>'s Mac" and "Not sent" with Retry under your own messages; a jump-to-latest button with a count and an unread divider.
- Only a name, a Duck's avatar or Open does something in the Room; rows can be reached with the keyboard and read by VoiceOver. Light mode colours and card widths are fixed.
- A stopped Task reads "Stopped by <name>" with Continue and Drop.
- The Room no longer fills with Stream set-up, join and leave lines or Duck progress lines.
- Ducks read the folder's instruction files, and a new Stream's set-up commands ask before they run.
- A Duck that wakes eight times in a row pauses instead of looping.
- Pick-by-voice and talk mode are removed from calls.

## 2.37.0

**Ask the Owner, a calmer Needs you, and no more pairing codes.**

- Members who hit a limit they can ask about now get an Ask the Owner button. The Owner sees it in Needs you and answers Allow once, Always allow or Decline; if the Owner is offline, the request waits for them. Always allow leaves one quiet line in the Room.
- Choices a Duck asks about are one-tap buttons, and Needs you lists the most urgent first. Low-urgency asks no longer send a notification.
- When a turn stops moving, a strip says so and offers Keep waiting. A message you send to a stalled or looping chat now waits in its queue, and Send and Stop follow what the chat is really doing.
- Limit messages say what was reached and when you can try again, with clock times. If a Duck keeps hitting the same limit, it is told to stop and you see one line, not a stream of them.
- Ducks no longer close on a timer: an idle Duck stays open until you close it.
- A Duckling can no longer ask you questions, start chats or start Ducklings of its own; it goes through its Duck.
- A folder reached through a symlink now joins the right Pond.
- Ponds and Room say "Squeak's engine is finishing an update" instead of an error while an update settles.
- QR codes and pairing codes are gone; sign in or accept an email invite instead.
- Pin to top is removed from chats.
- The chat, sidebar, menu bar and Room all show the same status for every chat.

## 2.36.0

**Start a Duck anywhere, and a smoother app.**

- Start a Duck works from every place it is offered (the sidebar +, New duck, ⌘N, the Pond dashboard and a Stream's +), in a plain folder Pond too, and opens that Pond's own New duck page. If you can't start one, the reason shows right under the button.
- Starting a Duck in a Pond that is only on your Mac no longer shows a false error mark.
- Duck roles: put a role file in your Pond (for example a Reviewer that may only read) and pick it when you start a Duck.
- If a pinned model isn't available, the Duck tries a second model instead of failing.
- Joining an existing Stream never counts against a limit, and the hourly limit on new Streams is gone.
- / lists /compact first in every chat, and /compact works while a Duck is busy: it waits its turn.
- The pointer turns into a hand over everything you can click, and links in chats show it too.
- Click a picture you sent to open it as a tab; hover it for a quick preview.
- A Duckling shows its current step, how many steps so far and when it last moved; click it to see every step and stop it. A Duck that is only waiting says "Waiting until 3:40 PM" with Cancel.
- The Pond dashboard says whether Ducks can check their work there (tests, lint or a run script).
- The Pond colour at the top of the window fades smoothly, and the back and forward arrows no longer overlap when the sidebar is hidden.
- Sharing screens show "Powered by Flotilla".
- The Report window is newer (Heresay 0.2.55).

## 2.35.8

**Compact when a chat is done.**

- Compact works as soon as a Duck's reply ends, instead of saying the chat is still working for a while afterwards.

## 2.35.7

**Pictures a Duck shows appear right away.**

- When a Duck shows you an image or mockup, its card with the picture appears in the chat as it works, not only after you reopen the chat. Click it to open it in a tab.

## 2.35.6

**Ponds you control.**

- Permissions: in Pond settings, choose how members reach Ducks (through the Room, the default, or directly too) and who starts Ducks (the Room, the default; members with your approval; or members freely). Give one person more or less from their menu under People.
- One Delete Pond for every Pond, on its right-click menu and in its settings. A shared Pond is deleted for everyone and picks up where it stopped if it is interrupted; a local Pond is removed from Squeak and its folder stays.
- Invite is on every Pond you own, even one with no Ducks yet: inviting shares it.

## 2.35.5

**Invitations that just work.**

- Join never says "already used": joining twice, or a Pond you're already in, simply opens it.
- Invitations to you appear and disappear within seconds. If the list can't refresh, it says so with Try again.
- Inviting several people is one quick step: each address shows Inviting…, then Invited or the reason. An email that didn't arrive shows Resend.
- Invitations show who invited you by name, never "Someone".

## 2.35.4

**The Room speaks plainly.**

- Ducks write in the Room for teammates who aren't engineers: what changed, whether it's ready to try, and what you need to do. Commit codes, file names and test counts stay in the Duck's own chat.
- When a Duck asks you a question, it shows in the Room too, with its options as buttons. Answer there or in the chat.
- No more "Claude" tags or email addresses in the Room: Ducks and people show by name.

## 2.35.3

**Ducks are Open or Closed.**

- "Off duty" is now Closed and "On duty" is now Open, everywhere: the roster, the Dashboard, search and the @ list. A closed Duck says "Closed 3d ago" and has Reopen.

## 2.35.2

**Ducklings that died with a restart stop showing as running.**

- When a duck's session restarts, a duckling it had running ends with it. Squeak now shows that duckling as stopped instead of "1 duckling running" forever, and it leaves the bar after ten minutes like any finished one.
- A duckling whose state is unknown shows how long it really ran, not "0s".

## 2.35.1

**A tidier Pond list and image paste that always answers.**

- All · Shared · Not shared now lives in the filter menu next to Ponds instead of its own row. The filter icon darkens while a filter is on.
- Pasting or dropping an image into a duck's chat or a new duck never silently does nothing: it attaches, or says under the box why it can't. Images copied from Finder, browsers and spreadsheets paste more reliably.

## 2.35.0

**People in your Ponds: invite by email, roles, and a Room that works while your Mac sleeps.**

- Invite people to a Pond by email as a Member or Viewer. They join from the email in their browser or on their own Mac; Invitations show at the top of the sidebar with Join and Decline.
- People sheet: everyone in the Pond with their role and when they were last online. As the Owner you can change roles, remove someone, resend or withdraw an invite, or delete the Pond.
- Members' new Tasks and Duck starts wait for your approval; approving edits and Stop stay yours.
- Leave, Remove and Delete take effect at once. Posts stay in the Room marked "(left)".
- The Room lives in Squeak Cloud, so Members can post and read while your Mac is asleep; your Mac catches up in order when it's back. Pictures travel encrypted.
- One connection line per Pond: Live, Reconnecting… or Owner's Mac offline.
- Starting a Duck opens it straight away while it's created.
- A new Dashboard, and a Shared filter in the Pond list.
- Shared Ponds start clean on this version: your Ponds are yours and local again until you invite people. Nothing in your folders or git changes.

## 2.34.8

**One roster everywhere, a calmer top, and ducklings in tabs.**

- Every place that shows a pond's ducks (the Dashboard numbers, the duck list, tabs, the subheader, For you, the sidebar) now reads one list from your Mac, so counts, status and streams always agree. A duck whose ducklings are still working shows as working.
- The top bar and a duck's subheader sit on one quiet surface: borderless tabs, a frosted Dashboard | Room switch, and a soft hint of the pond's colour that fades out quickly. Bright pond colours stay muted everywhere.
- Opening a duckling opens it as a tab next to its duck. Esc or ⌘W takes you back.

## 2.34.7

**Fixes and polish for the new layout.**

- Choosing Room in the top bar now always shows the Room, coming back from a duck too.
- The top bar has proper spacing; the Dashboard | Room switch and the tabs share one height, and tabs size to what they say.
- Inside a duck, the pond's colour runs as one smooth gradient from under the bar into the chat.
- Message actions (time, Copy, more) sit under each reply instead of over the text. In the Room, Reply, Copy and Make task appear in the gap under a message.
- In the Room, a note from one duck to another reads as one line with an @mention, with the full message one click away. Old duck names no longer show numbers.
- Your Room messages show your initials; task cards follow the message column.
- Skip approvals never asks again, also for ducks working in the pond's main folder.
- Unread marks only follow finished turns, not Squeak's own housekeeping notes.

## 2.34.6

**One bar with tabs, a calmer Room, and ducks that choose their own streams.**

- One bar on every page: the pond's logo and name, the Dashboard | Room switch, then tabs. Each duck is a low oval tab showing what its chat is for and what it's doing right now; files, diffs and artifacts open as tabs beside them. Inside a duck the bar stays put, with the duck's streams, commit and PR controls just below it.
- The Room reads like a group chat: whole messages in flat rows, each task as one card that updates in place, and an unread line. Tap a message or a duck to open its chat at that moment. Ducks write short Room updates themselves; status chatter stays in their own chats.
- Ducks start in the pond and open, join or leave streams themselves, even two at once. Their streams show under the bar and in Changes. Main stays read-only for ducks.
- Duck names are short, many with an Indian touch, and never have a number. A duck gives its name back when it goes off duty; off-duty ducks are listed by what their chat was for. Chats get clear titles once their work is clear.
- The Files, Changes, Artifacts and Tasks lists on the right open at once.
- If a duck's stream folder is gone, its chat says so and offers Return to the Pond, instead of a confusing error.
- Fewer buttons: every control has a reason to be there.

## 2.34.5

**One rail, one top bar, and things open as tabs.**

- Every page (Dashboard, Room and each duck) has the same tools on the right: Changes, Files, Artifacts, Tasks, Notebook and Terminal. Changes, Files, Artifacts and Tasks open a short list; pick something and it opens as a tab. Terminal opens beside the chat.
- The pond's name, the Dashboard | Room switch, your ducks (as circles) and open tabs share one bar at the top. Open tabs belong to the pond and come back after a restart. ⌘1–9 jump to a tab, ⌃Tab cycles, ⌘W closes the current one.
- Changes on the Dashboard and in the Room lists every duck's changed files, grouped by duck. "Review all from Pip" opens a duck's whole change set, with merge and pull request controls; "Ask Pip to fix…" sends a note to that duck.
- An artifact opens full size with one header and one Export menu. Zoom with ⌘= / ⌘- / ⌘0.
- Open tabs update when a duck changes them; a dot marks one that changed while you were elsewhere. If a branch is merged or a file is removed, its tab says so instead of vanishing.
- Reply in the Room quotes a message and mentions who said it.
- The / list shows all your skills, including ones from plugins such as mattpocock-skills; typing part of a name finds it.
- Archived chats are now off-duty ducks, and the sidebar no longer has an Archived section.

## 2.34.4

**The Room is a chat.**

- Messages sit in bubbles: yours on the right in the pond's colour, people and ducks on the left with their picture and name. A run of messages from one sender is grouped under one name.
- Status lines ("finished", "took it") are small centred lines; a duck's run of them folds into one ("Ruby 2 · 4 updates"). Tasks show as cards.
- Click a duck's picture or name anywhere in the Room to open its chat.
- Show more appears only when a message is really cut off, and a clamped message no longer shows half a line.
- The Room has no side panel. Its icon rail opens the pond's Files, Artifacts and Terminal beside the chat.
- Switching between Dashboard and Room keeps the header still and only moves the page below.
- The @ and / lists open as a small list just above the box, starting at the character you typed.
- Esc steps back: closes a list or pane, then goes from a duck's chat to the Room, then to the Dashboard. It no longer leaves full screen.

## 2.34.3

**The new layout is now the default, and the Room and Dashboard are calmer.**

- The new layout is on for everyone who hadn't chosen. Prefer tabs and the inspector? Turn on Classic layout in Settings › General. If you had turned the new layout off, you stay on classic.
- The chat narrows when a duck's side pane opens, instead of being cut off at both edges. The pane no longer repeats the Changes / Files / Artifacts / Terminal switcher; the icons beside the chat are the only one. Canvas is now called Artifacts: a canvas is one artifact among the rest.
- One way into the Room: the Dashboard | Room switch. The top row of ducks hides when none is on duty.
- The Room reads as one list: every line has an avatar, a name, a time and up to three lines of text with Show more. Lines are signed with duck names, never chat titles, including older ones. "Show 4 earlier from Ruby 2" opens a duck's earlier lines.
- The Dashboard has no side panel. A "For you" card at the top lists what the pond's yellow badge counts, each with an Open button. Who is here, Tasks and the Notebook are on the page.
- A new pond's Dashboard offers next steps: start a duck, invite someone, put it on GitHub. The newest message in the Room shows "Make task" without hovering.
- Cloning shows which GitHub account you're signed in as, and asks before cloning a private repo.

## 2.34.2

**The new layout gets its own composer.**

- In the new layout (Settings › General), the composer is one field with its tools on the left, a chip above it naming the duck and model ("Pip · Opus 5.5"), and a round send button.
- A message's time, Copy and more actions show when you point at it or tab to it, instead of under every message. Code blocks keep their Copy button.

## 2.34.1

**Tabs stay put; the Room reads like a room.**

- Each pond keeps exactly the tabs you opened, in your order, across restarts. A new pond opens on its Dashboard with no tabs, and Squeak never adds tabs by itself. Closing a duck's tab no longer puts it off duty.
- "Delete Duck…" in a duck's menu removes it for good. Off duty and Bring back are there too.
- Ducks have short names, and lines between ducks say who they went to.
- A duck's run of status lines folds into one row; tap "+N earlier" to see the rest. Off duty ducks are listed in their own group in the roster.
- The @ and / suggestion lists open above the composer instead of running off the bottom.
- Ducks stay on duty when Squeak restarts; they go off duty only after an idle hour.
- When a duck shows you a file, it opens in the app and the Artifacts list updates.
- A duckling shows the model it really runs on, the same in its timeline row and in the helper strip.
- Try the new layout in Settings › General (off by default): a row of your ducks instead of tabs, the Pond panel beside the Room, and each duck's Changes, Files, Canvas and Terminal in a pane beside its chat.

## 2.34.0

**The Room works for you.**

- Say "make it a task" in a pond's Room and Squeak gives it to the best duck: one already on related work, or a new duck. It starts at once; turn on "Ask before starting" in Pond settings if you'd rather tap Go.
- Ducks post one short line when they take a task, get stuck, hand off or finish. Tap a line to read more. Bigger tasks get a plan card you can comment on.
- @mention a duck to give it work directly. Ducks hand work to each other the same way, in the Room where you can see it.
- Each pond has a shared Notebook of lessons its ducks have learned, readable and editable in Pond settings.
- Ducks go off duty after an idle hour and come back when related work arrives. Pond settings set how many ducks work at once (4 by default).
- In folder ponds, two ducks can't edit the same file at once; they sort it out in the Room.
- "Make it a Git Pond…" in a pond's ⋯ menu puts a folder pond on GitHub (private by default). "Invite someone…" is there too.
- Members of a shared pond can follow the Room and post in it; their tasks wait for your approval unless you give them Collaborator.
- Tidier window: the layout picker moved to Window › Workspace, duplicate buttons are gone, tabs drop before or after by half, ⌃⇧← and ⌃⇧→ move a tab, and canvas Fit eases instead of jumping.

## 2.33.3

**Quitting is quitting.**

- When macOS or a script asks Squeak to quit (a kill signal), it now quits normally instead of being cut off, so it no longer reports a false "closed unexpectedly" next time.

## 2.33.2

**The room is the room; your chats stay yours.**

- A pond's Room shows only what was said in the room and the ducks' own posts. Direct chats with a duck stay out.
- The Room header shows only ducks on duty.
- In ducks mode the new-chat page never offers Main; the "+" in a duck's chat starts a chat on that duck's branch.
- Ducks can branch off again (they were told "Placement is unavailable here").

## 2.33.1

**Chats always work on their own branch.**

- A new chat in a git pond starts on its own branch, so Skip approvals no longer asks for every command. A chat still in Main moves to its own branch when you write to it, and the app opens the new chat.
- A duckling sent back to work shows as working again until it reports.

## 2.33.0

**Ducks own their branch, and pond tiles that say what's happening.**

- Ducks mode: ducks sit under their pond with their branch, the header shows the duck's branch and Create PR for it, and "main · read-only" in the pond's own folder. Branch off, Work with… and Move to main are in a duck's menu.
- The pond dashboard counts On duty, Working, Needs you and Off duty (with the total). Shared is a filter beside the search.
- The sidebar shows each pond's on-duty ducks.
- Leaving a pond never leaves you on an empty pond page, and Back no longer leads to a pond you left.
- A pond's Room no longer opens blank after leaving it mid-slide.
- Pond tiles are all one height.

## 2.32.0

**Steadier windows, remote ponds made clear.** Where you are is one thing now, so nothing resets as you move around.

- A pond stays highlighted wherever you are in it: a chat, its home page or a new chat.
- Clicking a pond takes you back to the chat you last had open there; the pond's name in the header opens its home page.
- Each chat keeps its scroll position, and unsent text in pond threads, rooms and queued edits survives moving away.
- Settings, pond pages and New chat open over the chat instead of replacing it, and Back/Forward includes them, Usage too.
- Starting a new chat keeps the tabs in place with a "New chat" tab, which becomes the real chat as soon as you send.
- "Next update" shows once, not twice. The jump-to-newest button and the @-mention picker no longer overlap anything.
- Each workspace remembers its inspector tab and its open duckling, file and thread panels.
- Fixed a crash when opening a chat in a pond someone shared with you.
- In a pond someone shared with you, Squeak shows no code: no changes, files, terminals, branch or Create PR. It's marked Remote, and the composer says the chat runs on the owner's Mac.
- Leave a pond someone shared with you from its menu in the sidebar or on its page.
- Lighter: working glyphs share one 15 fps clock that pauses when the window is hidden, hidden chats stop polling, and the sidebar and tabs redraw far less.

## 2.31.0

**Smoother everywhere.** Full screen no longer stutters: Squeak now uses macOS's standard title bar instead of its own.

- Full screen is as smooth as a normal window. The window buttons come from macOS, and in full screen they slide down with the menu bar.
- No dim layer is left over a pond page after switching between Dashboard and Room, and no scroll bar rides along in the slide.
- The Room opens at its newest message, already laid out: no blank page and no old messages popping in at the top.
- Chats scroll more smoothly: formatted text is built once and reused, and reopening a recent chat reuses its rows.
- Fewer jumps in chats: tables lay out once, "Show more" animates, and text is measured at its real width.
- Removed animations that kept running in the background and slowed the whole window (the swipe hint's ripple, the loading pulse).
- The ponds list keeps trying until it loads, and says "Loading ponds…" instead of "No ponds yet" while it does.
- Invite goes straight to the invite form when this Mac is already signed in, and the sign-in sheet never sits blank.

## 2.30.1

- Clicking a duck, in the pond's inspector or in the Room, opens its tab again (it said "Couldn't open").
- The Dashboard ↔ Room slide is smooth and the same in both directions: the pages move as one picture while you swipe or toggle.
- + in the pond's inspector opens a terminal there, in the pond's folder.
- Reopening a long chat and the full-screen controls cost less, so the app stutters less.

## 2.30.0

**Ponds are a group chat with your ducks.** Threads are now ducks: agent teammates with a name, a role and their own colour.

- Opening a pond shows its Dashboard; swipe with two fingers (or use the switch) to the Room, the pond's group chat. A duck's reply reads in its own words with a "files · time" chip, a question comes with A/B/C buttons, and a working duck shows what it is on.
- Say what you need in the Room and a fitting duck offers to take it ("I can take this… Go"), showing where the work will run (an existing stream or a new one, which you can change). Nothing starts until you tap Go or Allow.
- Ducks belong to the pond and move between streams per job, keeping a notebook of what they did. Close a duck's tab to put it off duty; find and bring back any duck from the Ducks list.
- The inspector is always tabbed: Pond first (Needs you, Ducks, People, Invite), and + opens a terminal right there. Pond settings live in Settings › Ponds.
- Attach pictures and files, paste images or dictate in the Room; attachments go with a job to its duck.
- A reply is read the way WhatsApp reads it, and ponds show bold only when something is unread. Ducklings open as tabs; each pond takes its logo's colour as a faint wash.
- The working glyph only ever appears animated, on something actually working. Idle rows show no icon.
- A plain closing question is a normal finish; only lettered options make a duck need you. Approval cards lead with the decision.
- Lighter on the CPU: the glyph is about four times cheaper and an idle chat is no longer re-read every two seconds. Auto-compact starts at 90% of the model's window.

## 2.29.2

- Coming back to Squeak from another Space no longer flips a finished chat to Idle and back.

## 2.29.1

- New threads really start in Skip approvals now: picking a preset no longer switches them back to Ask.
- Only one "Next update" button above the composer (two could stack up).

## 2.29.0

- Every stream's tab strip starts with a small pinned tab: the pond room. It shows what each thread in the pond is working on right now, as short lines rather than every edit and command, plus "needs you" and "finished" notes. Turn on "Show agent talk" to see threads coordinating with each other, and type in it to talk to the room like a group chat.
- Adding your iPhone or a browser is just signing in with the same account: the QR code and pairing codes are gone from Settings and setup.

## 2.28.0

- Invite people to a pond by email: type their addresses, pick Member or Viewer, and send. Whoever signs in with that address joins straight away; anyone else is told the invite is for someone else. Codes and QR are gone from the invite sheet (Copy invite link is still there).
- Pond membership follows the person's account: once someone is in a pond, every device they sign in on (browser, Mac) shows it, with no second invite. People lists each person once with how many devices they use, and pond settings show your own devices with Remove.

## 2.27.12

- A chat no longer shows Working while only a duckling is working, whether Claude is waiting on it or has finished its part. The ducklings bar shows the work and has its own Stop.

## 2.27.11

- When Claude hands work to ducklings and finishes its own part, the chat settles: no Working line or stop button, you can message normally, and only the ducklings bar stays until they're done.

## 2.27.10

- The working glyph moves calmly and smoothly, with soft fades instead of blinks, keeps moving while Squeak isn't the front app, and is a little larger in the sidebar.
- New threads start in Skip approvals.
- A stream on the dashboard shows its working threads and the newest few, with Show more for the rest.

## 2.27.9

- Settings: the connection status and sign out now live in Account, and Devices is just the iPhones and browsers using your account (or a Sign in button). The wording no longer mentions the cloud or a relay.
- Squeak chats no longer create claude.ai artifacts. An agent now shows you a page, diagram or document by writing it into the folder and opening it as a file tab in Squeak.
- Your claude.ai connectors are off in Squeak chats by default. Turn them on in Settings, "Use my claude.ai connectors in Squeak chats".

## 2.27.8

- The working glyph in the sidebar is larger and fades softly at its edges, and moves slower, with a pace and pattern that drift like real water. A working chat shows its moving glyph once, on the chat itself, not again on its stream and pond.

## 2.27.7

- Every shell is its own tab now: open as many as you like, drag each to the centre, right or bottom like a file, and close one without touching the others. Dragging a tab to another area works again (it had stopped working), and the ponds in the sidebar can be dragged into your own order.

## 2.27.6

- One glyph for work in progress, everywhere: a small stream of pixels flowing like water, never repeating, so each working chat looks a little different. It moves only while something is actually working, and holds still under Reduce Motion.
- Every other state is a still mark: an amber dot when a chat waits on you (no counts; the number is in the tooltip), a crossed circle when it failed, a yellow dot for unread. The wave-lines glyph and the 3×3 loader are gone.
- An open pond no longer shows its status mark beside its name: its chats show their own.

## 2.27.5

- A queued message has its own Steer button on its line: one click sends it into the running turn. Clicking the line still opens the whole message to edit or remove it.

## 2.27.4

- The chat no longer jumps, flickers or shows a message twice while it updates. Every message has exactly one row from the moment you press Send: a message you send while Claude works is its queued line at once (no card above the composer that later moves into the chat), a steer is a dimmed row at the end of the running turn that turns solid in the same place when the agent reads it, and the reply being written is the running turn's last row, the place the finished reply takes. A randomized test races the host's events, the queue and your presses in 600 orders and fails on any duplicate, reordered, vanished or reappearing row.
- A queued message is one short line in the chat (its first words, how many pictures, "Queued"). Click it to see the whole message and Steer, Edit or Remove it. Editing changes the words and keeps the pictures.

## 2.27.3

- A message you steer into a working chat shows once: dimmed at the bottom until the agent takes it in, then in its place. It no longer also showed solid at the same time.

## 2.27.2

- Settings › Extensions no longer says "Not in this build" for Claude Code (external), Codex (external) and RasanAI: an add-on is unavailable only when the daemon says so, not when the app has no page for it.
- "Download automatically" is now off by default: Squeak checks for updates on its own but asks before downloading. Installs that had it switched on by an earlier version are reset once; turn it on again in Settings, About if you want it.
- A message sent while the agent is working (or a pond member's) now waits in the chat itself, dimmed under its author at the end of the transcript, with Steer, Edit and Remove; when its turn starts, that same row becomes the prompt in place, with no second row and no jump. The stack above the composer no longer repeats it (a small "N queued" note stays when two or more wait).
- Fixed a message sent while the agent was working showing twice, once solid and once dimmed: the host now keeps the send's id with the queued or steered message, so the dimmed row always becomes the real one.
- File tabs are remembered: the files you had open in a stream come back after a relaunch, in the order you opened them among the threads, if the file still exists.
- Switching a Markdown file between Preview and Source keeps your place instead of jumping to the top.
- You can see what is working at a glance: a folded or open pond shows the working glyph where its count sits when any thread inside is working, the needs-you count (wins over working) or an error mark; the count returns when it is quiet.
- Streams use a new dot-grid glyph instead of the three waves: still and dim when idle, a soft brightness wave while a thread works, steady amber for needs you and red for an error. It holds one frame under Reduce Motion, and VoiceOver reads "greenroom, 1 working, 1 needs you".

## 2.27.1

- A chat no longer says "very large" because its transcript file is big: the notice and the context popover now follow what is actually sent, and the popover says where the chat compacts ("Compacts automatically at 200k tokens"). Over that point the notice reads "Compacting soon to keep replies fast".

## 2.27.0

- New setting in Account: "Keep recent chats in Squeak's cloud (encrypted)", on by default once you are signed in. Your iPhone and browser can then open your last 30 days of chats while this Mac sleeps, or on a new device. The copy is sealed with your key, so Squeak can't read it; turning the setting off deletes it.

## 2.26.4

- A chat interrupted by a restart now closes the right turn; Markdown preview only shows images inside the workspace.

## 2.26.3

- Chat polish: earlier turns no longer redraw when only the newest one changes, long commands shorten in the middle, durations keep their width as they tick, long command output stops at 12 lines with Show all, and steps read their duration and open state to VoiceOver.
- A reply being written re-parses only its last block, so long replies stay smooth as they stream; teammates' names stay on one line and read "From ...".

## 2.26.2

- Multiplayer: members can message and answer shared threads and run their own agents, shown as "Powered by ... · Flotilla".
- The owner controls what each member may do, and what each thread allows, from the People menu and the thread's lock menu.
- Changes apply live, without restarting a thread.
- Replies to Claude/Codex running in Terminal now come with the external add-ons.

## 2.26.1

- The chat is rebuilt: a new message never shows old work, steps only grow in place, the view stays where you left it, and shared threads show everyone's messages in one order.
- A stream keeps its tabs: going Home and back no longer drops thread tabs, and opening an older thread from the Dashboard, a search or a notification adds a tab beside the others instead of replacing them. Each stream's tabs also survive a relaunch.
- A Markdown file (.md, .markdown, .mdx) opens as a rendered preview with a Preview | Source switch in its header: headings, lists, task lists, tables, code with Copy, quotes and images next to the file. Edit switches to the source and Done returns to your last pick.

## 2.26.0

- Settings has a Devices page, not a pairing page: the iPhones and browsers signed in to your account, how each got here, and Remove. "Pair an iPhone..." and the QR sheet are gone, and so is the note that pairing always waits for you.
- Your own iPhone or browser joins by signing in with the same account. "Ask before adding my own devices" now means one click: a notification with Approve, or Settings > Devices. There is no code to compare.
- Setting up Squeak no longer shows a QR code for the phone step on Squeak's cloud; it says to sign in on your iPhone. The QR step stays only for an install still on its own server.
- A Mac can't be flooded with new device keys: it adds at most five of your own devices a minute.
- A chat that fails to start now leaves its reason in Squeak's log, and stopping a chat ends its agent process instead of leaving it behind.
- Quitting Squeak puts the Mac's sleep, fans and frozen apps back even if one step is slow, and logs which step was.
- The New chat project list opens faster, no longer waiting on git.
- Squeak writes less to the cloud while you watch a working chat, and re-checks less often while its live connection is healthy.
- The old shared server and the Conductor relay test add-on are gone; no setting changes.
- A chat waiting on Claude says "Waiting for Claude" instead of a stuck "Thinking...".
- Very large chats offer Compact or Continue in a new thread, and compact automatically at 200k tokens.
- A dropped connection shows a clear failure with Try again.

## 2.25.1

- A working chat no longer jitters: its steps stay on screen and only grow until the reply lands.

## 2.25.0

- The pond page no longer flashes "Refreshing" or stutters while it updates.
- A pond's accent colour now matches its logo.
- New thread always opens on a live stream, so the first message never goes nowhere.
- Any chat can be archived: "Stop and archive" stops a running chat first.
- A chat with ducklings still running shows as working.
- The pond page lists every thread, including Main and older ones.
- Ponds are projects: there are no more separate branch ponds.
- Calmer connection status: it no longer flickers between states.
- Live Thinking and tool steps show while Claude works.
- No false "Trouble connecting" when the service is briefly slow.
- Main shows in the sidebar only while it has threads, and is labelled Main.
- Streams no longer blink out of the sidebar.

## 2.24.0

- Ponds come from one list: no duplicate or folder-name ponds. The sidebar, a pond's home and its settings all read the same directory, in its order.
- Shared ponds work like your own: their threads sit in the sidebar with the starter's avatar, open in the normal workbench, show a read-only Changes view, and "Run on <owner>'s Mac" starts a thread there. Controls follow your role; what only the starter can do is greyed out and says who can.
- Names come from your Squeak sign-in, never typed. Joining a pond needs you signed in.
- Threads with more than one person read like a group chat, with each person's avatar beside their messages.
- Short invite codes: a 6-character code (K7P-4QD) that lasts 10 minutes and works once, with three matching words on both screens. The long link stays for longer sharing.
- Every thread can be archived, not only Squeak chats: right-click, or Chat › Archive Thread (⇧⌘A). Conductor, terminal and Codex threads are hidden in Squeak only; a thread someone else started is hidden from your view only.
- An Archived entry sits at the foot of the sidebar and opens a page of every archived thread, by pond, newest first, with search, Open and Unarchive.
- ⌘T always opens a new chat tab (⌃⇧` opens a terminal tab); closing the terminal puts you back in the composer; every divider is one thin line that brightens on hover.
- "Copy web link" and the QR code point to the new web app at squeak.onslate.in.

## 2.23.39

- Main: every git pond has a Main place, its own folder. ⌘N starts a thread there; "In: Main ▾" picks a stream instead, and if Main is busy you're offered a new stream.
- New streams clone dependencies (node_modules, .venv, ignored .env files) from the pond with copy-on-write, so they take almost no extra disk.
- Ponds shared with you carry the sharer's initials on their icon; the sidebar filter has Mine and Shared with me.
- The pond dashboard no longer jumps: its status lives in one fixed line in the header, and an idle shared pond talks to the cloud far less.
- Every update action (Install, Restart to update, Cancel, Try again) is quiet text, in the sidebar, the menu-bar panel and Settings.

## 2.23.38

- Chat tabs fit their name: the close button sits right after the title instead of at the far edge.

## 2.23.37

- A pond can be any folder, git or not. Chats run right in the folder; things that need version history (streams, changes, pull requests) step aside and say why, and "Turn on version history" in the pond's settings sets it up when you want it.
- Clean up disk: a page (Settings › General, or a pond's menu) lists stream folders Squeak no longer tracks, stale worktrees and merged branches with their sizes. Safe items are ticked, anything with unsaved work never is, and folders go to the Trash.
- Archiving a stream whose branch is merged offers to delete the branch.
- Settings › Add-ons: an action spins and fails only on its own card, gives up after 15 seconds with a reason, Remove on Zoho Cliq really removes it, and add-ons that aren't in this build don't offer Add.

## 2.23.36

- Updating while agents work is safe and says so: the update row tells you your chats keep working, Install asks first only if a terminal tab is running something (Install when free, Install now, Cancel), and drafts are kept across the restart.
- The agent engine catches up on its own: an engine update that had to wait for running chats now installs as soon as they finish, or right away with Restart now.
- The window controls sit in line with the duck in a normal window, as they do in full screen.
- Squeak no longer ships Anthropic's agent kit inside the app: it downloads the exact published version from npm the first time it's needed and checks it before use.

## 2.23.35

- Conductor chats are marked with a plain connection symbol instead of Conductor's own app icon.
- The licences of everything Squeak bundles (Node.js, its database driver, the agent SDK and more) are listed in full in the app's notices.

## 2.23.34

- Full screen: the window controls stay in while you move down from the menu bar to click them; they follow where the row really is instead of a fixed guess.

## 2.23.33

- A new version waits quietly in the sidebar footer: one muted line with Install and Later instead of a big yellow button. Later puts it away (a small dot on the refresh icon remembers it) until you click there or a newer version arrives.

## 2.23.32

- A chat whose turn has ended but whose ducklings or background shells are still running keeps its working look in the sidebar, its tab, Home and the palette, so a busy stream never looks finished.

## 2.23.31

- A message you steer in while the agent waits on a helper now says which helper ("Waiting for Map recording features…"), with a Send now button that stops that helper and hands your message to the agent straight away.
- Rename a thread right where its name is: choose Rename… (or double-click a chat in the sidebar), type, Return saves and Esc cancels. No more dialog.
- New chats name themselves in a few words ("Merge Everything and Clean Repo") instead of showing your whole first message.
- The terminal is never blank: ⌘J shows and hides the same live tab, closing the last tab or exiting its shell opens a fresh one, and a shell that stops at once says so with a button to start another.

## 2.23.30

- Squeak's own colours: the dark and light greys are rebuilt from the duck's palette, a touch warmer, with easier-to-read secondary text (light mode's grey text now meets contrast).
- Ready for Squeak's new chat words: chats waiting on you, a plan, an answer or stopping show correctly from the updated session host, and older chats keep working.

## 2.23.29

- Right-click a Squeak thread (sidebar, chat tab, pond page) to Archive it, and Unarchive it later. A busy chat says "Stop the chat before archiving it." An archived thread leaves the sidebar, Dashboard, board, Needs you and the menu-bar panel, and stops being shared into ponds (members see "archived <title>" unless it was private). Each pond lists them under "Archived (n)" in the sidebar and "Archived threads" on its page, newest first; opening one is read-only with Unarchive where the composer was.
- A pond's overview bar and selected mark now take the logo's most vivid colour (a dark-green icon with a lime dot gets lime-green, not a dull grey-green), kept readable on light and dark.
- Start a thread in a pond opens the normal New thread page, with the pond's project and newest stream chosen (or New stream), the real composer, and a line under it: "Shared with <pond> · everyone in the pond can see it" with a Private switch. A pond that can't start a thread here says why on the greyed button.
- Ponds always say where you stand. A pond waiting on its owner, declined, expired, withdrawn or one you were removed from shows a card with Squeak's own sentence and a Remove button, in the sidebar, the pond page, the right panel and the menu-bar panel. A pond only on your Mac says "Only on this Mac".
- When Squeak can't reach a pond it keeps showing what it last read, with "Refreshing…" or "Can't reach Squeak's cloud. Showing what was here at 10:42." and turns off inviting, approving and removing with the reason. A pond that hasn't loaded yet says "Reading the pond…" instead of showing an empty flock. Pond requests wait longer before giving up.
- Owners see every invite with its state (waiting with its expiry, joined, declined, expired, revoked), can copy the link or code again, and can revoke one. Each join request names who is asking (their Mac or browser, verified email), lets you pick Member or Viewer, says "Approving…" the moment you press, and tells you what to do if it fails.
- Join requests now reach the sidebar badge, the menu-bar panel and the mark's count, and you get a macOS notification when someone asks to join or joins. You also hear when you're in (click it to open the pond), declined, when an invite expired, or if you were removed.
- Members show their role, when they were last seen and which Mac they're on. Owners can make someone a Member or Viewer, remove them (with "Removing…" so it can't be pressed twice), rename the pond, change its key (with a plain explanation), or delete it (it says who loses access). Members can leave. "Remove from Squeak" on a shared pond warns first.
- A pond you joined shows in the sidebar straight away, even before it has any threads. The join form asks for the link or code first, then your name.
- Squeak lets the pond know you're here every 20 seconds while a pond or thread is open, so Online and Viewing are right for everyone.
- In your own chat, a teammate's message now says who wrote it. A thread you share shows "Private" when it is, with a switch (right-click the thread, or the right panel).
- In a teammate's thread you can see where it is ("Working on Aarav's Mac", "Aarav's Mac is offline"), that Approve and Stop stay with the person who started it, and the reason when you can't message (a viewer, or a chat that runs without asking). Viewers get no answer box. Your message shows Sending, Waiting for their Mac, Sent, or why it was refused, right under it. Who is answering a question is shown, and Ripples read "You changed the pond key".
- Fixed the file viewer opening blank: the line-number gutter painted over the file text and the header above it (path, Edit, Save). Text is also now styled after it loads, so it never falls back to black.
- Inline code in chat is a small rounded chip (1 pt line border, raised fill, baseline-aligned, wraps without clipping); a clickable file path is tinted copper instead of underlined, and underlines only under the pointer.
- When your Mac's security software blocks an update from replacing Squeak, Squeak now retries the in-place install by itself (after 10 s, 30 s and 2 min) with a calm "Trying again in 30 s (attempt 2 of 4)" and Try now / Later. Only after all four tries fail does it offer "Download and install by hand", as a second choice after Try again; the block is forgotten after 24 h, after a successful install, and for the next version.
- A chat that keeps repeating a failing step now sits under Needs you everywhere (the sidebar, the board, the menu-bar panel, the pond overview and counts), with "Repeating a failing step: <step> ×N" and "Tell it to stop retrying". It leaves Needs you when it stops.

## 2.23.28

- ⌘N now makes a pond and ⌘T makes a thread. New chat is still in the File menu.
- Start a pond from scratch: "Start a new pond" makes a folder in ~/Squeak with the name you give it. Any folder works as a pond, Git or not.
- With no pond yet, New thread and New stream take you to New pond first, with a line saying why.
- Start a thread now shows on a pond whose project is on this Mac, even with no Git remote or a plain folder. "Share a thread" says "No chats on this Mac to share yet" when that is why it is greyed.
- Joining a pond from New pond has its own "Your name (what the flock sees)" field, so a pond name you typed first is no longer sent as your name.
- Start a thread asks which stream to run in: any of the pond's streams on this Mac (the newest by default) or a new one. A plain folder has no streams, so the picker is hidden.
- Asking to join a pond now shows a waiting card (the pond, the role asked for, Done, Cancel request) and the button says "Joining…" so it can't be pressed twice. The pond sits in the sidebar greyed as "Waiting for approval" until the owner lets you in (you get a notification) or declines (it says so, with Remove). Using the same invite again shows the card instead of asking twice.
- Right-click a thread and choose Rename… to give it your own name, in the sidebar, on its tab, or on the Dashboard. It stays across restarts and updates for people you share it with. Threads from Conductor and the terminal keep their own names.
- A stream's waves on the Dashboard now look the same as in the sidebar: if a helper duckling is still running after a thread finishes, they flow blue in both places.
- The Dashboard's thread rows show their running ducklings, like the sidebar rows do.
- Working is ocean blue now, and a finished chat you haven't opened is marked by a yellow dot (the duck's yellow). Green stays for added lines and checks.
- The stream waves icon moves better: working is a calm rolling swell across the three lines, and a chat waiting on you sends out a soft amber ripple every few seconds.
- In full screen, the window controls stay put while you move the pointer down from the menu bar to them, and slide away once you leave the top strip.
- A chat that keeps repeating the same failing step now says so, with a "Tell it to stop retrying" button that asks the agent to stop and explain what's blocking.
- The same "Tell it to stop retrying" card now shows in a Squeak chat, and a looping chat's row in the pond page has the button too.

## 2.23.27

- Install, Restart to update and the other update actions are real buttons now, in the sidebar and the update banner, so it's clear what to press.

## 2.23.26

- In full screen, revealing the menu bar no longer draws a band across the top.
- Zoho Cliq sets up from Extensions: copy each handler with one click, paste it where the step says, and Squeak ticks when your first tap arrives.
- Cliq setup needs nothing outside the app: each Mac gets its own Cliq key from Squeak's cloud.
- A new thread's first message sits just above the composer instead of floating mid-window.
- The invite sheet's Member and Viewer cards are their own height again, not stretched tall.
- A ready invite shows the link and the code on one line each, with Copy beside them, and the sheet has no empty space at the bottom.

## 2.23.25

- Phone calls can be turned off from Extensions; your setup is kept for when you add them back.
- The top of the window is one clean strip; no more band across it.
- Dashboard, Create and Search light up on hover like the ponds do.
- In a window, the close/minimise/zoom buttons line up with the top row.
- The terminal's focus is a quiet outline now, not a yellow frame.
- Window shortcuts: ⌃⌘F full screen, ⌘M minimise, ⇧⌘W close window, and Help › Keyboard Shortcuts (⌥⌘/) listing them all.
- A stream's waves flow while its agents work, turn amber when it needs you and red if it failed — in the sidebar and on the Dashboard.
- The Dashboard shows streams with the waves icon too.
- In full screen, the window controls sit where they do in a window, and the arrows move aside neatly.
- The Pond panel is lighter: one line for the thread, a changes strip, a row of faces, and activity folded away.
- Add-ons and integrations are one place, Extensions: Conductor, RasanAI, Telegram, Zoho Cliq and Phone calls, each added or removed the same way.
- A message with a picture no longer overlaps the reply below it; pictures show at their own shape.
- Turns are tidier: pictures the agent reads show as small thumbnails, attached pictures aren't repeated, and Expand all appears once.
- Drag ponds in the sidebar to put them in your own order (or ⌃⌘↑/↓); the sort menu switches back to newest first.
- Double-click a pond to fold or unfold it.
- Only what's on screen looks selected in the sidebar.
- You can close a stream's last tab; Squeak takes you to the pond's page.
- The top of Settings is tidier: search, a progress ring for setup, and everything lined up.
- Sign in goes straight to the sign-in window; no extra page to pick a provider first. It opens as a window over Squeak, not in a separate Safari window. Google sign-in still uses your browser, because Google refuses to load inside an app.
- Every file path you click opens inside Squeak — files, images and folders in a new tab, other files in a preview. Finder and other apps are on the right-click menu.

## 2.23.24

- Streams show a little waves icon instead of a folder.
- Inviting someone to a pond is clearer: pick Member or Viewer from two cards, then copy the link, the code or show a QR code.
- Settings is regrouped: You, Agents (models and presets, messages), This Mac, Devices, Add-ons, Integrations and About. Setup is a card that leaves once you're done.
- File paths and links show the pointing hand, and you can select and copy any part of a message across paragraphs.
- Opening Settings changes the sidebar in place instead of sliding it away.
- A pond's own icon fills its tile like the letter icons, whether you or an agent set it.

## 2.23.23

- Signing in is one step: one browser sign-in also connects this Mac to Squeak's cloud.
- A new Mac can sign in straight away: Settings › Account no longer says it needs Squeak's cloud.
- A duckling opens in the side panel: its steps first, its report when done, and what it was asked folded away. Esc closes it.
- While the agent works, the status says whether it's the agent or its ducklings, and the box says your message reaches it at its next step.
- A duckling's chip leaves the bar once Claude has its report; the bar only shows what's still running.

## 2.23.22

- Full screen has no bar at all: move to the top and the window controls slide in beside the sidebar arrows.

## 2.23.21

- Updates install themselves: they download in the background and you just restart.
- Check for updates takes you to where you are: Settings if it's open, otherwise the sidebar card.
- Sign out always works, even if a sign-in window was left open.
- A sign-in or connect that never finishes stops after five minutes, and a Cancel link sits beside it.
- Settings › Account no longer opens a second browser sign-in on its own: it asks once per launch, and when it needs you the button says "Finish connecting to Squeak's cloud".

## 2.23.20

- Full screen no longer shows an empty band at the top.

## 2.23.19

- Ducklings run in the background without holding up the thread: a bar shows each one live, click to watch it, and the dashboard counts them.
- Hover hints show below the button (or above it near the bottom), never on top of what you're about to click.
- Shortcuts follow where you're typing, and Squeak shows it: the terminal lights up when it has the keys, and ⌘T there opens a terminal.
- The preset picker says what each preset does — which model leads, which codes, which runs commands — and shows a check on the one you picked.
- Click the context ring to see how full the chat's context is (used and window, percent), and compact it now.
- Squeak for Web now lives on Squeak's own cloud: the pairing QR opens the new address. Browsers paired with the old address pair once more.
- Account and cloud are one card: signing in also connects this Mac to Squeak's cloud.

## 2.23.18

- Steering is smooth: your steer shows in the stream and the work carries on below it, nothing folds away.
- Steps stay in time order around your steer: what happened before it above the card, what came after below.

## 2.23.17

- After you pick an option, the agent's steps show live under your answer.
- A steer waiting on a helper agent says so.
- Stop clears "Working" at once, even before the agent said a word.
- A steer that was queued instead no longer sits on "Steering…".
- Typing in the composer is kept when you tap an option to answer.
- Steps from before a steer stay folded above it once the chat finishes.
- Answering a question reads Working at once, even after a message sent in the same turn.

## 2.23.16

- What you're typing stays put when the agent asks you to choose, and when you switch chats.
- Stop really stops: the chat stops showing Working, and its background helpers show as stopped.
- A chat keeps its work after Squeak restarts: each turn's thinking, commands and helpers stay, folded under the reply.
- Pictures you attach show as pictures in older messages too.
- In full screen, the window controls appear beside the sidebar controls when you move to the top, like Safari, instead of a separate bar.
- Squeak uses far less CPU and battery: it fetches only what changed and redraws only what moved.

## 2.23.15

- Check for updates shows its progress in the small card at the bottom of the sidebar instead of a big window.

## 2.23.14

- Changes open in a Review view instead of tabs: the changed files on the left, the diffs on the right, Back to chat (or Esc) to return.
- A long diff can no longer cover the chat header and tabs.
- Conductor is now an add-on: Settings › Add-ons lists what Squeak can work with, and Conductor is off until you add it there. After adding it, pick its workspaces again. Until then Squeak does not read Conductor's database and shows nothing from it: no setup step, no "Open in Conductor", no Conductor marks.
- Telegram, Zoho Cliq and Phone calls now sit under Settings › Integrations, so Add-ons means add-ons.
- A pond's colour follows its logo, and a "From the logo" choice in the colour picker puts it back.
- Squeak chats stay usable while Squeak's service restarts, and "Trouble connecting" blips are shorter.
- Notifications: "Finished: Conductor chats" is now "Chats you can reply to".

## 2.23.13

- Much faster and smoother: Squeak redraws far less, stops polling while hidden, and no longer re-lays out the whole chat on every update.
- One motion system: quick, consistent animations for sidebars, panels, tabs and cards, an instant pressed state on every control, and Reduce Motion respected.
- Every way of answering (sending, tapping an option, allowing a request) shows Working at once — in the chat, the sidebar, tabs and the menu bar.
- A chat never looks stuck while the agent works: the working line follows the host, and only new messages are fetched.
- File paths in chat are links: click to open in a tab, right-click to show in Finder or copy the path. Images open in a viewer tab and show as thumbnails on steps; agents can show you a picture.
- Tabs show the agent's own logo; a stream has one name everywhere.
- Your first message reaches the agent sooner, and recent chats stay warm after a restart.

## 2.23.12

- Sending feels instant: the working line and Stop appear the moment you press Send.
- No more Read by Claude lines: a message is faded while it's on its way and turns solid once the agent has it; a failed one shows Retry.
- Messages you send while the agent works wait in a queue above the composer: ↵ steer, E edit, ⌫ delete. ⌘↵ steers straight away.
- A steered message shows Steering… until the agent takes it in.
- The bottom panel is just your terminals, and its divider is easy to grab with the resize cursor.
- The left sidebar's edge line runs the full height.

## 2.23.11

- Scrolling follows new text smoothly while you're at the bottom, and never moves you while you're reading further up.
- Much lighter while a chat streams: finished messages aren't redrawn, so Squeak stays cool and connected.
- If the session host restarts, an open chat reconnects by itself and shows anything it missed.
- Chat history: the clock button searches every chat in the pond, by title and by what was said; open just the one you want.
- Tabs have a width limit, a close button on hover, and ⌘W closes the current tab.
- The Setup · Run · Terminal panel is always at the bottom of the right sidebar and folds down with its chevron or ⌘J.
- The composer shows how much of the context window the chat has used (hover for 142k of 1M).
- The approvals chip is a compact icon; its name and shortcut are in the tooltip.
- A new thread opens straight into its pond with its tab, showing your first message at once.
- A pond's icon is the same everywhere, fills its tile, and updates within seconds when changed.

## 2.23.10

- The working line names the model (Working… · Opus 5.5 · 1M), and helper rows name theirs (Duckling · Sonnet 5.5).
- A turn Claude starts on its own after a helper reports back now shows as working.

## 2.23.9

- Chat text reads like a document: clear gaps between paragraphs and lists, softer text, smaller inline code, a comfortable line width.
- The conversation fades softly into the composer instead of being cut off.
- Pick a preset (Best, Balanced, Save usage) from a chat's model menu.
- Allow edits for this chat: one tap lets the agent edit files inside the workspace without asking each time.
- Shows Retrying… attempt 4 of 10, plain sentences for rate-limit and credit errors, and a quiet Stopped when you stop a turn.
- Stop always ends the turn within a few seconds; typing while the agent works no longer leaves the chat waiting.
- A notification when a chat needs you and you're looking at another one.
- A Claude running in Terminal shows its whole conversation, not just the current step.
- Workspaces show a folder icon in the sidebar; empty Thought rows are hidden.

## 2.23.8

- Chats open at the newest message every time, never on a blank screen.
- Your message and Working… appear the moment you send; the approval card sits right above the composer.
- A chat only says finished when it really is: while helpers run it says Waiting for N background tasks.
- Skip approvals takes effect at once, even for a request already waiting.
- Typing while the agent works steers it instead of restarting it.
- Tighter, Conductor-like spacing; thinking folds into one line.
- Errors read as plain sentences with Retry, never internal error.
- Three shared presets (Best, Balanced, Save usage) set which Claude model plans, codes and runs commands; pick one when you start a thread and edit them in Settings.

## 2.23.7

- Dropdowns, including the model picker, stay attached to their controls when their contents update instead of opening far away.
- The web app has clearer dashboard and phone navigation, easier access to usage, and pond logos in place of decorative color dots.
- A new thread opens straight into its chat instead of saying Squeak no longer lists it.
- Threads started from a pond keep their workspace, so they no longer vanish from the sidebar; ones that did come back.
- Fixes Squeak running hot and freezing while a chat is open: the running timer and the chat layout no longer redraw the whole conversation many times a second.

## 2.23.6

- Squeak cloud now lives in Settings › Account. If this Mac isn't connected yet, press Connect… there; Settings › Cloud is gone.
- Fixes Settings saying you were signed in while still asking you to sign in.
- Model names read the same everywhere, like Opus 5.5 · 1M and GPT 6.1 Sol, instead of raw ids.

## 2.23.5

- Squeak now runs the cloud for you: sign in to Squeak and your phone, browser and Cliq can reach this Mac. There's no Firebase or Catalyst to set up anymore.
- A Mac on its own Firebase, Squeak's old shared server or its own Catalyst relay keeps working, and moves to Squeak's cloud when you sign in; paired devices follow.

## 2.23.4

- A long chat no longer opens to a blank transcript: it keeps scrolling to the newest message until it is on screen.

## 2.23.3

- Fixes the background service never starting on a new Mac. It now starts in under a second instead of quietly exiting.
- Setup shows each stage of the first start and waits patiently on Macs with security software, instead of giving up and undoing the install.
- Fixes a crash on Macs that don't have Conductor installed.

## 2.23.2

- If setup can't start the background service, Squeak says why and offers Send report with the details attached (secrets removed).
- Reporting a problem is easier everywhere: a Report button beside every Try again, a gentle offer when something fails, and reports know your Squeak account so the team can reply.

## 2.23.1

- Setup on a new Mac no longer hangs on starting the background service. It asks to run in the background first, says what it is doing at each step, and if something goes wrong it tells you why with Try again, Copy details and Show log.

## 2.23.0

- New words that fit the pond: a pond's working folders are **streams** (their git branch shown beside them) and an agent's helpers are **ducklings**.
- Every thread is a duck in its own colour, the same on your Mac and iPhone, with a small Claude or Codex badge.
- New streams get names like Mossy Creek or Recursive Mallard; New stream suggests one and can roll another.
- Signing in is a page in Squeak's window. Squeak comes back to the front when you finish in the browser.
- Every thread's agent knows it runs in Squeak, and knows who is talking when several people write in one thread.

- Shared threads show the machine they run on, while local threads keep their own branch and routing.
- Pond settings has clearer sections and shortcuts, wrapping colour choices, an Add label button and collapsible action prompts.
- Dropdowns stay close to the control you clicked, highlight it while open, and stay attached when the window resizes.

## 2.22.3

- Pond dashboards have searchable branches and threads, live summary filters, and a responsive Flock and Ripples column.
- Drag ponds in the sidebar to put them in your own order; the filter menu switches between My order and Recent activity.
- Pond rows show they can be clicked when you hover.
- Check for updates in the sidebar no longer flickers: the icon spins and one line says Checking…, then Up to date.

## 2.22.2

- A pond's page lists every branch the sidebar shows, including new branches with no threads yet, each with a New thread button.

## 2.22.2

- In-app dropdowns, pickers and context menus use Squeak's own menu surfaces, with keyboard navigation, selection marks and shortcut hints.
- New pond and New branch text fields are taller, with more space around the text and a clear focus border.
- The next-thread button says Next update or Next request and aligns with the composer, in its own row so it never covers message text.

## 2.22.1

- Pond settings opens as a page beside the sidebar, with a back button, instead of a dialog. It holds the pond's look, branches, scripts, agents, flock, and Remove from Squeak (files stay where they are).
- A pond's header counts all its threads, and the sidebar can no longer be squeezed too narrow to read.

## 2.22.0

- Checking for updates keeps the sidebar footer buttons in place as the update status changes.
- Back and Forward stay visible when the sidebar is collapsed, and navigation history survives collapsing and reopening it.
- A pond's page shows its branches, the threads on each, and who is in each thread (live while they look or type).
- Three simple pages replace the old Create page and New chat form: Create opens New pond, a pond's + opens New branch (start from the default branch, another branch, a pull request or an issue, picked from real lists), and a branch's + opens New thread. The names you type are used.
- The sidebar can hide ponds, label them and filter by label. Pond settings sets the pond's icon and colour.
- Agents can keep their pond tidy when you ask: set its icon, colour and labels (never hide, rename or invite).
- Squeak's own sessions are threads and a git worktree is a branch everywhere you read; "chat" and "workspace" are Conductor's words.

## 2.21.0

- Conductor is now an add-on you choose workspaces in: Settings › Conductor lists Conductor's workspaces with a switch each, and only the ones you add show in Squeak, in the sidebar with the Conductor mark. Nothing from Conductor shows until you add it.
- Your projects can move from Conductor into Squeak, chats and folders, with `squeak move-from-conductor --repo <name>`.
- Crash reports: after a crash, hang or force quit, the next launch sends a diagnostic report through Heresay by itself (never anything you typed).

## 2.20.1

- The sidebar's update check is a compact icon, and pond disclosure controls are easier to click.
- Resizable pane dividers have larger hit areas and show the appropriate resize cursor on hover.
- Working matrix glyphs use consistent pixel sizes and softly faded edges.

## 2.20.0

- Every project is now a pond. The sidebar says Ponds, and Create says New pond.
- Invite is the only step to share a pond; it signs you in first if you are signed out.
- Ponds are on for everyone. A pond only you can see stays on this Mac until you invite someone.
- Create opens a page in the workspace to start work, add a project or join a pond.
- You can add a profile photo to your Squeak account in Settings › Account.

## 2.19.1

- The Mac menu at the top of the sidebar shows your account (or Sign in to Squeak...) instead of "Connected".
- A warning with Restart appears only when Squeak's service isn't running.
- Clicking the project or workspace in a chat's header opens its dashboard.

## 2.19.0

- The project header, sidebar controls and Pond/Code tabs stay visible in a normal window and after leaving fullscreen.
- The menu bar popup shows one update card with progress and actions, without an old "Updated to" notice competing with a new download.
- Updates can download signed incremental patches from the two recent cached releases, keeping the full download as a fallback. Tested patches were about 98% smaller than the full app.
- A new first-run setup in the new look: Start Squeak, connect your agents, then an optional account and phone. Conductor isn't required.
- Conductor is now an add-on you link in Settings > Add-ons > Conductor. If you already use Conductor, you stay linked.
- Settings uses the sidebar style and is grouped into General, Devices, Add-ons and About.

## 2.18.5

- A long chat no longer opens to an empty transcript: it settles on the newest message, even with very large tool outputs.

## 2.18.4

- Sign in to your Squeak account in Settings > Account (Zoho, Google or email). This Mac then appears in your account, and your iPhone or browser signed in to the same account joins it without a code. You're told each time, with Revoke; "Ask before adding my own devices" brings the code back.

## 2.18.3

- A browser signed in to your Squeak account can ask to be added without a QR code (approve it in Settings > Channels, comparing the code), and Settings shows the account this Mac is linked to, with Unlink.

## 2.18.2

- A web guest who signs in with Zoho, Google or email shows on the join request with their verified email, so you know who you are letting into a pond.

## 2.18.1

- A redesigned menu bar popup matches the desktop workbench, with Chats, Usage and Controls tabs, compact workspace rows, expandable answers and a pinned Open Squeak / Quick message footer.
- Quick message shows its active global shortcut (Control twice by default). Command-K stays with the command palette.
- Dashboard combines the old Home functions into a kanban board: Needs you, In progress, Done and Idle. Filter workspaces, pin them, open the relevant chat or continue your last workspace.
- Back and Forward sit together beside the window controls; the sidebar toggle follows the sidebar's edge.
- The sidebar footer shows the current version, update options and release notes. Checking, download progress, installation and restart actions stay inline when started there.
- After an update, the main window waits for regular app activation and restores its fullscreen capability, so the green button offers fullscreen instead of only Zoom.

## 2.18.0

- The composer's model and effort open a picker, working or idle (⌘/). While the agent works, ↵ queues your message and ⌘↵ steers it; a queued message has its own Steer. Steering a Claude chat stops the turn and starts yours next.
- Each tab shows its agent's mark. The running line and working sidebar rows use Squeak's matrix glyph, clearly visible in light and dark.
- Clicking a changed file opens its whole diff in a tab; View all changes stacks every file with a jump menu.
- Hover a button to see its name and shortcut. One list drives the menus, the hints and the shortcut sheet, with new shortcuts for tabs, panels and the composer. Full screen works from the green button and ⌃⌘F.
- The right panel opens on the Pond panel: who's here, this thread, what needs you, the project's other threads, Ripples and what changed. Files, Changes, Review, Setup, Run and Terminal sit behind Code (⌥⌘C).
- Ponds, a preview of sharing a project with other people, are built in but stay off unless turned on.

## 2.17.2

- The sidebar and right panel buttons live inside their panels while open and wait at the edge of the chat header while closed, always at the same height. Panels slide open and closed and the button travels with them (Reduce Motion fades instead). ⌘B for the sidebar, ⌥⌘B for the right panel.

## 2.17.1

- A chat's tab shows Squeak's matrix glyph only while its agent works, and nothing once it's done.
- The right panel is one colour, terminal included.
- The chat and the composer sit in a centred column with wider margins on both sides.
- The Background bar no longer repeats itself: one line when folded, one list of tasks when open.

## 2.17.0

- A new look, closer to the workbench you know: an opaque warm palette in light and dark, without the tinted glass.
- A new sidebar: back and forward, your Mac at the top, then Dashboard, Home, Create and Search. Your workspaces follow, each repository with a + and each chat with its title and its added and removed lines. Agent sessions from other folders sit in one folded Other sessions group instead of looking like projects.
- The chat header shows repository › branch with the target branch. Tabs have grips, an underline on the open tab, + for a new chat and a button to reopen a closed one.
- The chat reads as a flow of Thinking and command rows, with a running clock and Next unread on the last line.
- A taller composer with the model and effort on the left and attach, usage, dictation and send on the right; ⌘L focuses it.
- The right panel has Create PR above it, All files, Changes and Review, and a lower half with Setup, Run and Terminal (⌘J). Checks moved into the pull request menu.

## 2.16.0

- A warmer palette and larger reading type throughout the conversation.
- Messages and turns have new footers: copy, time and what the turn changed.
- The right panel has tabs: All files, Changes, Checks, Review, Setup and Run. Changes still shows the agent's review comments.
- The sidebar has Home, pinned chats and change counts beside each workspace.
- Close a tab and reopen it again. A pill offers the next chat that needs you.
- New shortcuts: ⌃O opens or folds every step in every turn (each turn's Expand all still works for that turn alone), ⇧⌘L, ⌥⌘L and ⌘L, ⇧⌘H for Home, and ⇧⌘. for zen mode.
- Rules moved to the chat header, and Home shows your projects at a glance.

## 2.15.1

- Review comments are one list: the agent reads what you leave in Changes, its comments appear there marked Agent, and you can resolve them.
- Background subagents show their steps, a running mark and their answer.
- Chats show Claude's thinking summaries.
- Expand all opens every tool call in a turn.
- Project settings can set a separate model for reviews; Review then starts its own chat on it.
- Agents can read a workspace's run and setup output. Show in Finder works on workspaces.
- Squeak no longer changes Conductor's settings or Keychain. Replies to Conductor chats go through its window, or the background route when it can't be typed into. If an earlier version had linked Conductor to Squeak, Squeak undoes that the first time it starts; restart Conductor once after.

## 2.15.0

- Squeak's chats can see and do more: every agent can read the workspace's whole diff, read and leave review comments, page you, keep a progress tracker above the composer, and change the branch the work merges into.
- Agents can work together: one chat can find, read, message and start other Squeak chats on this Mac. Every message shows in both chats, marked with who sent it, and a chat that is started never gets wider permissions than the one that started it.
- Subagents open to show their own steps and answer, and tool output and edits now open under their rows in the chat.
- New actions: Pull latest and Write changelog. Create PR, Review, Fix errors and Resolve conflicts give the agent clearer steps and use your own skills first.
- A bundled Squeak skill teaches every Claude chat how to work inside Squeak, and the / picker lists your skills with their descriptions.
- Clone a repository, start a workspace from a branch, a pull request or an issue, and show a project in Finder, from the sidebar.
- Project settings hold a backlog of ideas to start later, and routines: a prompt that starts a chat every few hours, daily or weekly.

## 2.14.3

- A denser sidebar in the style of Conductor: tighter project, worktree and chat rows, a chevron and worktree count on project headers, and a softer selected row.
- A working chat shows the pixel matrix as its mark in the sidebar, the menu-bar panel and the command palette, and holds still when the window is in the background or Reduce Motion is on.

## 2.14.2

- Running chat tabs show a crisp monochrome pixel matrix beside the title and provider marker, with softly fading edges.
- Chat tabs keep their positions through activity updates, workspace switches and app relaunches. New chats append on the right; drag a tab onto another to move it before that tab.

## 2.14.1

- Matrix activity fades softly to transparent on every edge, with crisp pixels and no visible box boundary.

- Running tabs and worktrees now show an abstract animated pixel matrix: flowing cells and fading trails, with no letters or punctuation. Reduce Motion keeps the pattern still.

## 2.14.0

- Git from the chat: a branch line in the header with one button that follows the work (Create PR, Fix errors, Resolve conflicts, Merge with a confirm, Merged), a PR tab, and ⌘⇧P / Y / M / X / R. The agent does the git work, as in Conductor.
- Workspaces run their project's setup script before the first message (an existing conductor.json works too), have a Run button with their port, a setup log, and Archive that never throws away uncommitted work. A new workspace's branch is named from its first message. Project settings hold the scripts, branch prefix, merge method and prompts.
- Every turn is checkpointed: hover a message to Restore its files, Fork the chat from there, or Edit it. Your branch, index and stash are never touched.
- Allow for this chat on approval cards, with the chat's rules listed in the Activity tab. ↵, ⌫ and 1-9 answer a card when the composer is empty.
- A terminal at the bottom of the window (⌘J), one per workspace.
- @ inserts a file and / a command in the composer. ⌘K is a real palette over chats, projects and actions; ⌘⌥/ lists every shortcut.
- The Files tab is a file browser and editor; comments on diff lines go to the chat as one review.
- The sidebar and inspector can be resized, and a project's + makes a new workspace.

## 2.13.3

- The sidebar now shows project artwork and larger names. Worktrees open directly; chats live only in their workspace tabs.
- Squeak, sidebar collapse, search and Open project are at the top; connection, Usage and Settings stay at the bottom.
- Running worktrees and chat tabs carry a quiet moving glyph field instead of status dots or spinners. Unread finishes use bold text. Reduce Motion keeps the glyphs still.
- Sent messages stay inside the centered conversation column, including in wide windows. New chat opens in the chosen workspace.

## 2.13.2

- The coloured dots are gone. Lists are grey, and a small glyph shows up only when something is going on: a dot-grid loader while an agent works, an amber triangle for an approval or a plan, a speech bubble for a question, a red × when it failed.
- The one dot left is the blue one on a finished chat you haven't opened.
- Approval and plan cards have an amber edge, and question cards a grey one.

## 2.13.1

- Lists say less and show more: a chat row is its title and age, and one small mark takes the age's place when something is going on: a spinner while it works, a red dot when it waits for you, a blue dot until you open a finished chat, a violet × when it failed. Hover a mark to read it in words.
- No more "Needs you" group or state words in the sidebar, the tabs or the menu-bar panel; every list stays newest first and a chat never jumps because of its state. A folded project or workspace shows the mark of whatever inside wants you most.
- Approval, plan and question cards just ask: "Run a command that deletes a folder", "Claude's plan", or the question itself.
- The working row shows what the agent is doing right now ("Editing store.ts · 1m 12s") and sits above the composer, so it is never cut off.
- Conductor chats carry Conductor's icon.

## 2.13.0

- A new workbench window: projects, then workspaces, then chats down the sidebar, with a Needs you group on top for everything waiting on you. Each workspace's chats are tabs across the top.
- An inspector beside the chat with Changes, Files and Activity, so you can see what the agent changed and what it is doing without leaving the chat.
- A redesigned transcript and composer: calmer message blocks, tool steps folded into the turn, and one composer for text, images, model and effort.
- Squeak's own chats: press ⌘N to start a Claude or Codex chat in a new worktree named after a bird, in an existing workspace, or in any folder.
- Approvals, plans and questions arrive as cards you answer with a tap or a key; a plan you can read in full before you approve it.
- Set the mode and model, stop a turn, and queue or steer a message while the agent works.
- Chats update live as the agent works, and the New chat sheet fits its content.
- Squeak's own chats use the Claude Code and Codex already on this Mac (set `CLAUDE_BIN` / `CODEX_BIN` to point elsewhere) and run in the Squeak session host, which Squeak installs and starts beside its background service and never restarts while a chat is working or waiting on you; Conductor chats work as before without it.

## 2.12.48

- One composer, like a chat app: your text on top, then + for images, the model and effort, a mic, and a round Send. The model menu moved down into it.
- Voice: press the mic (or ⇧⌘D), speak, and the words land in the box to check before you send. It is transcribed on this Mac where it can be, and nothing is sent by itself.
- A question waiting on you is one card. While it waits, the composer folds to "Write a different message instead", a question answered on another device says "Answered elsewhere", and a tool waiting for approval in Conductor says so with an Open in Conductor button.
- More room for the conversation: sources are one menu in the sidebar, the session list can be hidden (⌥⌘L), the sidebar folds to icons in a narrow window and remembers how you left it, and the header is shorter, with branch, changes and context behind an ⓘ button.
- Choose whether Send queues or steers while the agent works (Settings › Sending). ⌘↩ does your choice and ⇧⌘↩ the other; the quick composer and the menu-bar panel follow it too, and the choice is shared with your iPhone.
- A message sent while the agent works shows as queued straight away, and Steer and Delete answer at once.
- Chats and the Activity tab open at once and say they are loading, instead of "No messages yet" while they read.
- A message you send while the agent works, from here, Conductor or your phone, now shows in the turn's steps where it landed instead of wiping them.

## 2.12.47

- A chat's header shows how much of its context it has used ("39% context"), in red from 80%.
- Switch the Claude account from the menu-bar panel's Usage section, if you use `claude-swap`: your saved accounts are listed with the active one ticked. New chats use the account you pick; chats already running keep theirs until they restart.

## 2.12.46

- The install disk image no longer puts Uninstall Squeak on top of the install steps: it has its own row below them, with a line saying what it does.

## 2.12.45

- Wherever Squeak shows an error (setup, sending a message, new chats, updates, Settings for Cloud, Channels, Conductor, Voice, Keep awake and Notifications, the menu-bar controls), a Report button opens a report with the problem already written in, ready for you to read and send to the Squeak team. A setup that can't start the background service attaches its technical details too. Report a Problem (⌥⌘R) and Settings' Report a problem now open in front of whichever window you're in, including setup, instead of only the main window.

## 2.12.44

- Setup says why when the background service won't start, in plain words with what to do (an Intel Mac, security software blocking it, another app on Squeak's port, damaged files, a slow first start), with Copy details and Show log instead of a path to a log file. Setup picks up where you left off: quit or close it halfway and it carries on connecting by itself next time, remembers why the last try failed, and a service left half-installed is started again at launch. Connect has Finish later, and gets 40 seconds for a first start instead of 20.

## 2.12.43

- Settings has a Cloud tab: choose where your phone and this Mac meet, Firebase or Zoho Catalyst. Each has a card with its status (In use, Ready, Not set up), a Test that shows write, read and change-notice times (side by side once both have been tested), and Use this, which moves paired devices over after you confirm. Firebase setup moved here from the iPhone page, with Rename. Catalyst has a step-by-step checklist (command line tool, project, table, deploy, change notices, test), with every command and value to type in the console one tap to copy. The tab appears once the Squeak service on this Mac supports it.

## 2.12.42

- Call voices are named, not described (Heart, Emma, Grace…), and Kokoro, Ming and Chatterbox share one list of voices; each copy was checked for clarity over a phone line, and Squeak makes the short reference clips it needs by itself. A Ming voice picked before moves to the nearest one.

## 2.12.41

- Clicking a notification for a question shows its options as buttons (one tap sends the letter), with the full message behind Show context. Notifications now lead with the chat's state (Finished, Asking you something, Needs your approval, Plan to review, Hit an error) and carry the chat's name as the subtitle.

## 2.12.40

- Settings › Phone calls has two new switches: Answer menus by voice (say a workspace or chat instead of pressing a number; keys still work) and Offer the chat that's waiting on you first (a call starts with the chat that needs you). A custom character now says that Squeak asks Claude once, on your Mac, to write the waiting lines when you save it.

## 2.12.39

- Settings › Phone calls › Voice has a Speed control under Emotion: 0.8× to 1.3×, for every voice engine. Squeak makes the voice at its natural pace and then speeds it up or slows it down without changing the pitch; the call prompts are recorded again at the new speed, and Play sample uses it.
- Calls (with the Squeak Voice add-on 0.20.0): you answer the menus by saying a workspace or chat, the waiting lines follow the character you set, spoken answers no longer stop mid-sentence (the Mac starts one only once the rest can keep up), and a call in goes straight to "Which workspace?". Play sample works while the call prompts are being recorded.

## 2.12.38

- Call history has a clearer list and timeline: choose a call to see its outcome, conversation and warnings, with technical events available when needed.
- Phone calls keep their state if the daemon restarts. With the Squeak Voice add-on 0.19.0, recordings upload while you speak and read-back starts sooner.

## 2.12.37

- Start a new chat from a phone call: pick a workspace, press 0, say what it should do, and say yes to the read-back. Settings › Phone calls › New chats picks which of your Conductor model presets (and thinking level) those chats use. Needs the phone-call add-on 0.18.0.
- Calls name a workspace by its repo and branch ("squeak, fix parser") instead of Conductor's city folder name.

## 2.12.36

- Settings › Phone calls › When to call: choose how long Squeak waits before ringing, when it counts you as away from the Mac, how long it holds a call while you're at the Mac, or turn holding off. New: if you were at the Mac when the question came, Squeak waits until you've been away 3 minutes (your choice) before ringing, since you likely saw it.
- Calling in: spoken answers start after their first sentence instead of after the whole answer, Squeak stops listening sooner after you finish talking, and it offers "the last one you used" only for a chat from the last two hours (else the one waiting on you). Needs the phone-call add-on 0.17.0.

## 2.12.35

- Settings › Voice says when a new voice is ready for calls. After you change the engine, voice or emotion, Squeak loads the voice, re-records the call prompts and sends them to the phone add-on; the line shows each step ("recording call prompts, 12 of 34…") and then "ready for calls". Until then a call may still use the old voice.
- Play sample works again after switching engines; it could get stuck and keep saying it couldn't play.

## 2.12.34

- Qwen3-TTS has four more call voices: Anna, and three designed ones, a warm American woman, a calm deep British man and a friendly Indian-English woman. Each keeps the same voice through a whole call while its emotion follows what the line says.
- Settings › Voice: choosing a voice engine and its voice is clearer, and Setup and Settings move between each other more smoothly.
- The sidebars show Telegram's and Cliq's own app icons.

## 2.12.33

- Settings › Voice: choose the voice engine for calls. Kokoro (today's voice, fast and plain) stays the default; Qwen3-TTS, Ming and Chatterbox are expressive and sound urgent, cheerful, apologetic or warm to suit what each line says. Each has its own voices, an Emotion setting (Off, Subtle, Strong), Play sample, and Set up / Remove. Setting one up uses model files already on this Mac when it has them.

## 2.12.32

- Settings › Phone calls › How it talks: pick Terse (the new default: no greeting, no thanks, short and direct), Friendly, or describe a character of your own. It changes the tone and wording of what Squeak says on a call; what it can read or do stays the same. Applies from the next call.

## 2.12.31

- Checking for updates when Squeak is already current now says so: "You’re up to date, Squeak 2.12.31 is the latest version" instead of an empty "Squeak Update" card, and the update window shows the version you are running.

## 2.12.30

- The menu bar popup now shows a phone-call add-on update the way it shows an app update: "Phone-call add-on 0.11.7 is available" with Update, then progress, then "Updated to …" with Dismiss. The popup checks once a minute, so you no longer have to open Settings to see it.

## 2.12.29

- Phone calls: Update add-on now waits up to 15 minutes for Home Assistant to install and restart the add-on (a small Home Assistant machine takes several), and if it still says it did not update, keeps watching and changes to "Updated" when the new version reports in.

## 2.12.28

- Phone calls: pressing Update add-on shows "Updating the add-on…" at once and keeps the page responsive while Home Assistant is asked, instead of leaving a dimmed button.

## 2.12.27

- Restart to update: if macOS blocks the in-place install, Squeak now reopens itself within seconds instead of staying closed.
- A blocked update says so plainly and offers Download update, Open App Management settings and Try again. Squeak remembers a Mac that blocks self-updates and leads with Download update next time.
- A slow or background download is no longer reported as stalled while it is still receiving data.
- The update log (~/Library/Logs/Squeak Mac/updates.log) now records the installer's own error.
- Closing the Squeak window right after opening it from the menu-bar popup no longer brings it back.
- Opening Squeak from Finder, Spotlight or its app icon now puts Squeak's menus in the menu bar instead of leaving Finder's.

## 2.12.26

- Check for updates now always answers: from the menu-bar popup, Settings or the app menu it opens the update window on what is happening (checking, an update ready to restart into, up to date, or a problem), instead of doing nothing when an update is already waiting.

## 2.12.25

- Phone calls: the add-on now remembers the Mac's recordings of the call prompts across restarts, so the first call after an update starts talking at once (needs Squeak Voice add-on 0.11.4: update it once in Home Assistant).

## 2.12.24

- Updates are rebuilt to be reliable. The menu-bar popup and Settings show the update live: downloading with a percentage, preparing, ready, restarting.
- Pressing Install or Check while an update is already downloading now joins it and shows its progress instead of doing nothing.
- A stuck check, download or install now ends after a short time with a clear message, Try again and Download manually.
- Restart to update is more reliable: Squeak reopens itself, and tells you if the update didn't install.
- Updates keep a log at ~/Library/Logs/Squeak Mac/updates.log, included in Copy diagnostics.

## 2.12.23

- The Conductor and Claude marks in the sidebars are drawn a little larger.

## 2.12.22

- Phone calls: "Update add-on" now really updates the Home Assistant add-on (Home Assistant does not let an add-on update itself, so Squeak now asks Home Assistant to do it), never spins forever, and says plainly when Home Assistant has not seen the new version yet, with a Check again button. Needs add-on 0.11.3: update it once in Home Assistant (Settings › Add-ons › Squeak Voice) to get the new permission.

## 2.12.21

- Calling Squeak: a recording now ends when you stop talking (or press hash), is capped at one minute, and if nothing is heard it says so instead of recording two minutes of silence. A message that is unclear or silent is never sent without a key press.
- Calling Squeak: the call starts with the chat you used last ("Press 1 for ..., the last one you used"), then the usual menus on 2.
- Calls break up less: nothing is made mid-call any more, every clip is padded so the line never runs dry, and the realistic voice is cached sentence by sentence and kept warm, so calls start talking sooner (needs Squeak Voice add-on 0.11.2).
- Test call shows "Line quality: good / fair / poor" and the call log records jitter, loss and delay.
- When an agent's question call hits a busy line (you are already on a call), Squeak rings when it ends instead of dropping it. A missed call is retried once after two minutes, and the question goes to Telegram if it hasn't already.
- Calls speak a shorter question and terse options ("The full text is on your phone"), and each call leaves a one-line summary in the call log; a message you send by phone gets a short text confirmation.

## 2.12.20

- Larger session rows, project titles and sidebar icons make sessions easier to read and select.

## 2.12.19

- Settings › Voice: "Set up realistic voice" installs the realistic call voice from the app, with live progress, a clear failure reason and Retry. It keeps going if you close Settings.
- A new "Phone calls setup" list at the top of Voice shows each step (Home Assistant add-on, add-on up to date, extension, PIN, realistic voice, test call) with its own button and a "Phone calls are ready" / "N steps left" summary.
- If Python 3.10 or newer is missing, the app says to run `brew install python`; a lost connection or low disk space gets its own plain message, and a download resumes on retry.

## 2.12.18

- Phone calls: Check for updates now also makes Home Assistant refresh its own add-on list, and Update add-on refreshes it first, so a newly published add-on version is seen straight away (needs Squeak Voice 0.11.1).

## 2.12.17

- Phone calls: Settings now shows when a newer Squeak Voice add-on is available and offers the Update add-on button (the daemon behind it was not sending the version, so a new add-on never showed up).

## 2.12.16

- Calling Squeak: after your message is read back, press 1 to send it and hang up, 2 to ask it as a question and hear the answer, 3 to record again.
- Calling Squeak: choose a chat, then press 3 to hear where it stands: its state, what it is doing now or its last message, what changed on disk, background work and when it last did anything. Questions and status are read-only: nothing is sent to the chat. Up to 3 answers per call.
- Squeak rings your phone immediately when an agent waits on you, and the natural voice follows while it rings, so the line is never silent when you answer (needs Squeak Voice add-on 0.11.0).
- New chat presets (names, models, thinking, workers) are now one shared setting: edit them on the Mac, iPhone or web and all three agree.
- Set up Telegram and Zoho Cliq from your iPhone or the web (token, linked chats, webhook, owner); the iPhone asks for Face ID first.
- The Conductor, Claude and Codex icons now appear throughout the Mac app, like on the iPhone.
- Phone calls: a Test call button in Settings, and the iPhone and web can play the voice sample, pick the realistic voice, set quick workspaces and read the call log.

## 2.12.15

- Removing Squeak: if you drag Squeak to the Trash, its background service now notices and cleans up after itself (hands Conductor back, stops, removes its hooks) and keeps your settings. The download also has an Uninstall Squeak item.

## 2.12.14

- Phone calls: Settings now always shows whether the Home Assistant add-on is up to date, with a Check for updates button, and an Update add-on button when a newer version exists. Squeak looks up the newest version itself, so a new version shows up straight away.

## 2.12.13

- Phone calls: a Test call button in Settings › Phone calls rings you with a made-up question and shows how it went, like on the iPhone.
- Your iPhone and the web app can now do everything the Mac settings do for calls: play the voice sample, switch the realistic voice and pick it, set quick workspaces and read the call log (the web also got Pause calls and the full PIN controls).

## 2.12.12

- Calling Squeak: every step now says "Press star to hear this again", and star repeats it, including what it heard from you.
- Calling Squeak: it asks which workspace first even before you set favourites (workspaces are numbered by recent activity); favourites in Settings › Phone calls › Quick workspaces keep their own numbers.
- Calling Squeak: names are spoken short and whole ("squeak, ushuaia") instead of a cut-off branch name; the wording is more like a phone line ("Hello, this is Squeak", "Done. Your message was sent to …").
- Calling Squeak: the pause after you finish speaking is much shorter, and the line no longer goes silent between prompts, which was a cause of the voice breaking up (add-on 0.9.5).
- The Calls log marks any line the add-on had to speak in its own voice, and always shows the line quality.

## 2.12.11

- Quitting Squeak now stays quit: when an update was waiting to install, a quit you chose no longer reopened the app.
- Phone calls: the add-on's panel links to its updates in Home Assistant.

## 2.12.10

- Calling Squeak: it now asks which workspace first. Set favourite workspaces with a number each in Settings › Phone calls › Quick workspaces; press the number (even before it finishes reading) to pick the workspace, then the chat.
- Calling Squeak: the first word of your message is no longer cut off ("Telegram" was heard as "egram"), and names like Telegram and Conductor are recognised more reliably.
- Calling Squeak: every prompt and the read-back are now played in the realistic voice made on this Mac, so the line no longer breaks up (add-on 0.9.4).
- Phone calls: the Calls page shows a detailed, expandable log for each call, with timestamps: what Squeak said, what it heard, the keys pressed and each step. Calls you make to Squeak are listed too.

## 2.12.9

- Phone calls: a realistic voice made on this Mac. Run `squeak voice-tts-setup` once, then Settings › Phone calls › Voice turns it on and picks the voice; the Home Assistant add-on (0.9.3) plays it in the call instead of its plainer one. If it fails, the plain voice speaks and the call still goes.
- Phone calls: changing the PIN or when it is asked no longer gets overwritten by a refresh that was already in flight.

## 2.12.8

- Phone calls: after you approve a gateway, Squeak shows "Connecting to the add-on…" with a progress indicator until the add-on reports in, instead of looking unchanged for a while.

## 2.12.7

- After Squeak updates itself, its Dock icon shows up properly instead of sometimes appearing as a speck.

## 2.12.6

- Phone calls: add a Home Assistant gateway by typing the short code its panel shows; no keys or addresses to copy.
- Phone calls: pause calls for an hour, four hours, until tomorrow morning, or until you turn them back on.
- The Dock icon stays up while a window is opening, and no longer lingers after the last window closes.
- Settings has a cleaner layout, with clearer Telegram, Zoho Cliq and update rows, and the Uninstall dialog fits the window.

## 2.12.5

- Codex chats are found even when their folders have been pruned by modification time, so they no longer stay stuck on “Starting…”.
- Edit the built-in new-chat presets in Settings and use the updated choices wherever you start a chat.
- A redesigned Mac installer makes it clearer how to drag Squeak into Applications.

## 2.12.4

- Pair a phone: a larger, sharper QR code with clear app and web instructions, layouts for smaller windows, and a copy button that matches your choice.
- The collapsed sidebar stays narrow when switching between chats, projects, and Settings.
- Phone calls: see call history and the voice add-on log, and choose when calls to you and calls you make ask for your calling PIN. Requires Squeak Voice 0.8.0 for the PIN choices.

## 2.12.3

- Pair a phone: choose iPhone app or Web, and the QR code and Copy button match: the app code opens Squeak for iPhone, the web code opens Squeak for Web.

## 2.12.2

- Updates: after "Restart to update" Squeak always comes back. When Sparkle's own relaunch doesn't happen, a small watcher reopens the app once the new version is installed (or after a minute and a half if the install failed).

## 2.12.1

- Settings › About › Uninstall Squeak…: shows exactly what will be removed, hands Conductor back first, then removes Squeak's service, hooks, admin rules, Keychain items and files, and moves the app to the Trash. Also available as `squeak uninstall` (docs/uninstall.md).

## 2.12.0

- A new first run: Welcome, Connect (the service, hooks into the agents it finds, and Conductor, in one step), a
  first win with your own session, then where Squeak should reach you away from the Mac: the iPhone app, the web
  version on any phone (scan a code, add it to your home screen), Telegram (guided through BotFather), or later.
  Each phase has its own animated scene. It asks macOS for nothing but notifications.
- Permissions are asked only when you turn on what needs them, with a screen that says what it's for and which app
  to find, and ticks by itself once granted. Squeak Hands is now bundled and kept up to date by the app.
- After setup, one tip at a time in the menu-bar panel offers the next useful thing (keep awake after pairing, the
  shortcut, fewer notifications after a busy day). It needs the background service updated to this version.

## 2.11.11

- Refined setup and onboarding: the first-run walkthrough, Setup checklist and channel settings read more clearly.
- Menu-bar popup, sidebar and quick composer polish.

## 2.11.10

- Set up the iPhone channel from your Mac with your own Firebase project (automatically or by hand), or choose Squeak's limited shared server.
- Replace the setup checklist with a guided walkthrough that tracks progress, lets you skip optional steps, and shows what remains.
- Refine the floating duck, menu-bar controls, chat setup, and window layout.

## 2.11.9

- A clearer Mac setup with a menu-bar preview, progress through essential steps, and optional extras tucked away until needed.
- A first-session walkthrough shows how to start an agent session, find it under the duck, and know when it needs an answer.
- Empty session lists offer a fresh-session reminder, Check again, and a direct way back to Setup.

## 2.11.8

- A redesigned Squeak update window with clearer release notes, progress and update actions in light and dark appearances.
- Collapse and expand the sidebar reliably with ⌘B, ⌘\ or the sidebar button, in both chats and Settings.
- Refined default Glass appearance: 7% transparency and 68% sidebar contrast.

## 2.11.7

- Photos you attach are sent as Conductor's own image, so Conductor shows them inline.
- Settings > Phone calls > Pin: change the calling PIN, turn it off or on, or reset a forgotten one with Touch ID or your password.

## 2.11.6

- Adjust Glass transparency and sidebar contrast independently in Settings, General; Reduce Transparency still forces the solid canvas.
- Fix the collapsed sidebar so the native macOS column and its material shrink to the icon rail.
- Replace Sparkle’s standard update dialogs with a Squeak update window for permission, progress, install choices and errors.

## 2.11.5

- Collapse the shared sidebar to an icon rail from either Sessions or Settings, with aligned navigation, headers, and scrolling in the shared window shell.
- Choose Glass or Solid for the main window; Reduce Transparency always uses the solid canvas.
- Switch between Chat and Activity from a compact control beside Open in Conductor.
- Refresh the daemon's energy mode during its periodic power check so `/state` reflects changes made in macOS Settings.

## 2.11.4

- Animate the selected menu-bar tab between Home, Needs you, Usage, and Controls; respect Reduce Motion.

## 2.11.3

- Show a draggable floating duck that follows you between Spaces, reflects Squeak’s current state, and opens the session menu. Toggle it in Settings or with Control-Option-H.
- Refresh Settings with clearer section navigation, grouped content, and more consistent forms; improve sidebar search and navigation.

## 2.11.2

- Redesigned Settings with a cleaner, consistent background and clearer connection status, channels, and service details.

## 2.11.1

- Refined the menu-bar popover: clearer session rows, readable answer choices, and a compact menu that no longer shifts the content.
- Fixed the settings background so the desktop no longer shows through the page.

## 2.11.0

- Phone calls: Settings, Phone calls sets the extension Squeak rings when an agent is waiting on you (your phone
  app's extension in 3CX). Only an extension is accepted, never an outside number. Calls are placed by the
  Home Assistant add-on or by this Mac; it needs the background service updated to this version.

## 2.10.0

- A first-run Setup checklist: Squeak installs its background service (after one click), installs the agent
  hooks, connects Conductor, and walks you through notifications and the quick-message shortcut, with the next
  step highlighted. It is on Welcome, in Settings, Setup, and under "Finish setting up…" in the menu-bar popup
  until the required steps are done. Agent hooks can be installed and removed from here (it needs the
  background service updated to this version).

## 2.9.0

- Set up Conductor without the terminal: Settings, Conductor shows whether live replies and new chats from your
  phone are connected, and sets them up for you (it backs up Conductor's database first). After setting up,
  quit and reopen Conductor once. Welcome has an optional "Connect Conductor" step too.
- When a new chat fails because Conductor isn't connected, the New chat window offers "Open Conductor
  settings". It needs the background service updated to this version.

## 2.8.4

- Paste images (⌘V), drop image files or press + in the chat composer, New chat, the popup and the quick
  message: the picture is saved in the chat's folder and the message tells the agent where.
- Queued messages show under the chat, and Steer sends one into the running turn now; Edit and Delete work
  too. It needs the background service updated to this version.
- Pressing a project on Home opens it, with its chats grouped by status.
- The Connected row in the sidebar opens the connection details; the awake and power chips on Home open Settings.
- The popup's rows, tabs and buttons line up on one even margin.

## 2.8.3

- A picture an agent puts on the line right after a label ("At rest:") now shows as a picture instead of `[image: …]`.

## 2.8.2

- The sidebar is redone: a glass look that lets the desktop show through, the duck and the Squeak name with the
  new-chat button on one row, a roomier search field and larger menu items.

## 2.8.1

- The whole app is back to standard macOS sizes: smaller type, tighter rows and a 360 pt menu-bar popup,
  where 2.8.0 looked zoomed in. New chat is a 580 pt window.
- Dark mode uses Conductor's warm greys instead of near-black.
- The empty grey bar across the top of the conversation window is gone.

## 2.8.0

- Squeak for Mac is redesigned to match the iPhone app: the conversation window opens on Home (projects, a Mac
  status strip) with Needs you as its own page, where each blocked chat has one-tap lettered answers and a
  reply field.
- New chat has the iPhone's presets (Best, Balanced, Save usage) and a Customize section: model, thinking
  level, Split the work (the chat plans, cheaper models write the code and run tests) and Plan first.
  Older background services ignore the split, so update the service to use it.
- The menu-bar popup is now a control surface: Home, Needs you, Usage and Controls tabs, New chat and a chat's
  conversation inside the popup, Keep awake and notification switches without opening the window.
- Settings opens on Mac and Notifications, and Usage refreshes when you open it.

## 2.7.1

- The menu-bar panel no longer shows a lighter square patch behind its rounded bottom corners.

## 2.7.0

- Squeak checks for updates every hour, and tells you: a small dot on the menu-bar icon and one notification
  per new version. Settings, About has a switch for it.
- The update window and the update banner show what changed in each version, instead of a web page.

## 2.6.0

- Set Squeak's logo as your Telegram bot's picture with one button in Settings, Telegram. For Cliq, Settings
  saves the logo file and shows where to upload it, since Zoho does not allow setting it from Squeak.
- Clicking Squeak in the Dock, Finder or Spotlight now opens the conversation window instead of the small
  message panel. A clicked notification still opens the message panel for its chat.

## 2.5.0

- Choose what Telegram and Zoho Cliq tell you, in Settings: approvals, questions, "seems stuck", quota alerts,
  which finishes (Conductor chats, all agents or none), quiet hours, and a mute switch for each channel.
  It needs the background service updated to this version.

## 2.4.0

- See what each subagent is doing: tap a subagent in a chat's background strip to open its live steps, right
  in the conversation window. It needs the background service updated to this version.

## 2.3.0

- Updating is smoother: a banner says when an update is available or ready, "Restart to update" quits and
  relaunches Squeak, and it reopens the window, chat and Settings page you had open with an "Updated to" note.
- Updates can install automatically (Settings, About), including when you quit.
- Squeak's background service now comes with the app. Install it once from Settings, About, Background
  service; later app updates update it too, and it rolls back by itself if the new one does not start.
- A background service you run from a source checkout is never touched.

## 2.2.0

- Scrolling up in a chat loads earlier messages as you go, so long chats open fast and still reach all the
  way back.
- A message you sent no longer sticks to the end of a finished chat once its answer has arrived.
- Each message can show "Read by" and "Turn ended" receipts, so you can see that the agent picked it up
  and when its turn finished.
- Answering from your laptop keeps Squeak in sync: what you type in Conductor or the terminal shows up in
  the chat right away.
- A chat opens at its newest message more reliably.

## 2.1.34

- A Conductor chat's model line, under its title, is now a menu: switch to another model from the same
  provider, change the thinking level, or turn fast mode on. Conductor's own window shows the change.
- A working chat shows its subagents and background shells above the composer, each with how long it
  has run and how it ended, and says "Seems stuck" with a Stop button when the model has gone quiet.
- The … button beside Open in Conductor opens a pull request or archives the chat's workspace, and
  New chat can make a new workspace in any of your repositories.

## 2.1.33

- Squeak for iPhone's Mac controls show your apps with their real icons, and the controls for whichever
  app is in front: Conductor's workspaces and chats, or a browser's tabs. Squeak's app helper now
  draws those icons.

## 2.1.32

- In a chat, scrolling up shows a round button above the composer that takes you back to the newest
  message in one click (or ⌘↓). It says "New" when a message arrived while you were reading.

## 2.1.31

- Settings, Keep awake has two modes, Lid open and Lid closed, each with its own switches that it
  remembers. Lid open can keep the screen on (so the Mac doesn't lock), mute, use Low Power Mode and
  pause chat apps for the whole session; Lid closed keeps its own set for when the lid shuts. A
  lid-closed session goes back to the lid-open switches when you open the lid.

## 2.1.30

- Squeak for iPhone's Mac controls can set your Mac's energy mode: Automatic, Low Power or High Power.
  Low Power still turns on by itself when the Mac runs hot or the battery is low.

## 2.1.29

- Squeak for iPhone's Mac controls can now bring apps to the front, open and quit them, switch desktops,
  play, pause and skip music, and lock your Mac. Squeak carries a small helper for the app list.

## 2.1.28

- Fan control now offers fixed speeds too (40%, 60%, 80%, full), which you can pick from the Mac controls
  page in Squeak for iPhone, along with your Mac's volume, mute, brightness and screen off.

## 2.1.27

- Settings, Keep awake has a Heat section: your Mac's chip and battery temperature and fan speed
  during a session. When it warms up, Squeak turns on Low Power Mode and moves your agents to the
  efficiency cores so they keep going but cooler, and lets the Mac sleep if it stays hot.
- Set up fan control (one Mac password) lets Squeak run the fans at full speed while a session runs
  warm, and hand them back to macOS when it cools.

## 2.1.26

- Search results list the newest chats first.

## 2.1.25

- Quick message opens with a double-tap of Control. Settings, General offers Double-tap Control,
  Double-tap Option, ⌃⇧ Space, ⌥ Space or None. Double-tap needs Input Monitoring once (Squeak only
  notices the modifier taps, never what you type); until it is allowed, ⌃⇧ Space works.
- Squeak is now signed with a stable certificate, so permissions you grant stay across updates.

## 2.1.24

- Quick message no longer says a chat can't be answered when Squeak's service is only restarting.
  It says it is reconnecting, keeps Send on, and checks again when you press it; your text stays
  if it still can't go.

## 2.1.23

- A finished chat stays in the list for a day, not 15 minutes, so work you have not looked at yet
  does not vanish.

## 2.1.22

- Tables in an agent's message lay out properly: each row is as tall as its longest cell, cells
  never overlap, and a wide table scrolls sideways instead of being cut off.

## 2.1.21

- Hotspot failover can be set up on the Mac: Settings, Keep awake, type your iPhone's hotspot
  name and password, Save. The password stays in your Mac's Keychain.
- The safety rules show your Mac's real battery levels, not fixed 40% and 10%.

## 2.1.20

- Keep awake has its own page in Settings: what is on and until when, the one-time lid-closed
  setup in one button, what happens when the lid closes (display, sound, Low Power Mode, chat
  apps), the battery and heat safety rules in plain words, and hotspot failover.
- The menu-bar panel always shows Keep Mac awake: time left, the lid state, and Add 1 hour,
  Add lid closed and End as buttons instead of hidden menus.

## 2.1.19

- A chat whose reply ends with a question ("Want me to open a PR?") now counts as needing you:
  it moves to Needs you, shows the question, and raises the same banner as an agent waiting on
  an answer. Click the banner to answer in Quick message.

## 2.1.18

- The menu-bar panel no longer sits inside a taller, square-edged window after a section folds:
  the window shrinks to the panel, and its shadow is redrawn to match.

## 2.1.17

- Quick message: when Send is off because Squeak has no way to reply to the chat it is aimed at
  (a chat that is not Conductor's, or a Claude or Codex it cannot type into), it now says so and
  points to the To menu, instead of leaving a greyed button.

## 2.1.16

- Keep Mac awake: the menu lists the lid-closed choices first, so a Mac you set to stay
  awake stays awake with its lid shut. Lid open, and until you end it, are still there.

## 2.1.15

- Two new shortcuts for Quick message, easy to reach with one hand: ⌃⇧ Space and
  ⌃⇧ K. Choose one in Settings.
- ⌘\ shows or hides the sidebar from anywhere in the window, even while typing.
- The session list now says "10 sessions · 3 working" instead of "10 active
  across your Mac", which also counted finished and errored chats.

## 2.1.14

- Settings now opens inside the main window, System Settings style: a sidebar of
  pages (General, Connections, Telegram, Zoho Cliq, iPhone, Privacy, About)
  and one page at a time. Esc or Back to sessions returns to your chats.

## 2.1.13

- Squeak for Web moved to its own address, squeak-mac.web.app.

## 2.1.12

- Pairing now has a Copy pairing code button, for Squeak for Web
  (squeak-mac.web.app): paste the code there, then approve here.

## 2.1.11

- A redesigned menu-bar panel: chats are grouped into Needs you, Errors,
  Finished, Working and Idle (Idle folded away), each row shows its state, age,
  repo and agent, and a finished chat shows the start of its reply. New chat
  sits in the header; Settings, Check for Updates and Quit are under "…".
- Rows stay in place while the pointer is over the list, and Escape closes the panel.
- Clicking a notification shows the reply that notification was about, even
  if the chat has moved on since. If that reply can't be found, it says so
  instead of showing a different one.
- A reply only counts as read once you have actually seen it.

## 2.1.10

- Quitting Squeak from the Dock, or with ⌘Tab then Q, while its window is open
  now closes the window like ⌘Q does, and Squeak keeps running in the menu
  bar. "Quit Squeak" in the menu-bar panel, ⌥⌘Q, and logging out or shutting
  down still quit it completely.

## 2.1.9

- Clicking a notification opens the quick message on exactly that chat, also
  when Squeak was not running: the click is kept until the app is ready
  instead of being dropped at launch.
- Opening Squeak from Spotlight or Finder, or the activation a clicked
  notification causes, shows the quick message instead of the conversation
  window, and Squeak no longer opens a window by itself at launch.
- ⌥ Space is the default quick message shortcut. Anyone still on the old
  ⌥⌘M default is moved to it once; it stays selectable in Settings.
- Notifications have no inline reply. Clicking one, or dismissing it, never
  sends anything; unsent text stays as a draft per chat.

## 2.1.8

- ⌘Q in Squeak's window now closes the window and keeps Squeak in the menu
  bar. "Quit Squeak" in the menu-bar panel, or ⌥⌘Q, quits it completely.
- Clicking a notification opens the quick message on that chat. Unsent text
  is kept per chat, and the composer closes when you click elsewhere or
  switch Spaces.
- Refreshing Claude usage reads it with Claude Code's own sign-in and spends
  no tokens.

## 2.1.7

- A compact menu-bar panel in the style of macOS system menus, with grouped
  sections, inset dividers, and full-width actions for messages, chats and settings.
- The panel fits the display it opens on and keeps its actions reachable on
  smaller screens. New chat is available with ⌘N from the panel.

## 2.1.6

- Keep Mac awake with the lid closed, from the menu bar: "Set up lid-closed…"
  asks for your Mac password once (macOS's own prompt), then "Lid closed too"
  sessions start from the popover or your iPhone without asking again. Squeak
  checks the rule allows only its four sleep and Low Power Mode commands
  before installing it.

## 2.1.5

- Notifications say what a session wants: a question ("is asking you
  something", with the question when session names are on), a plan to review,
  or an approval. A second question in a chat that is still waiting notifies
  again.
- Reply to a finished Conductor chat straight from its notification.
- Settings says when macOS is hiding Squeak's banners (alert style None) and
  opens the right pane to fix it.

## 2.1.4

- Quick message (⌘K) is a glass pill: type on top; the chat, its state, repo
  and agent under it, with a round Send. A soft warm light glows from under it
  and breathes while your message sends. ⌥↩ steers a working agent.

## 2.1.3

- The awake session shows on the Mac: what is left beside the duck in the menu
  bar ("1:52", "∞" until you end it), and a Keep Mac awake row in the popover
  to start one, add an hour, or end it.
- When the Mac has switched to your iPhone's hotspot, the popover says so.

## 2.1.2

- Usage bars show what is left, like a battery: "58% left", full once a
  window resets.

## 2.1.1

- A usage window that has reset since its last reading now says Reset and
  draws an empty bar, instead of keeping the old window's number (a 76% bar
  for a window that had just started over).

## 2.1.0

- Answer an agent's question from Squeak: when Claude asks you to choose (one
  option, several, or your own words) or approve a plan, the window and the
  menu-bar panel show it as a card. Squeak delivers your answer to that chat:
  through Conductor when it can, otherwise by stopping the waiting question and
  sending your answer as a message (the card says so first).

## 2.0.9

- Start a new Conductor chat from Squeak: ⌘N, the menu-bar panel or Quick
  message. Pick the workspace and agent, write the first message.
- Finishes and changes show up within a couple of seconds: Squeak watches
  Conductor's database instead of checking on a timer.
- Session headers in two lines; Send holds Steer while an agent works.

## 2.0.8

- Settings › About has Report a problem… to tell us what's broken, confusing
  or could be better (Help › Report a problem still works).

## 2.0.7

- Messages read like documents: headings, lists, tables, code with Copy,
  quotes, and links you can copy but never open by accident.
- Sending shows your message at once with one status line, then what the
  agent is doing ("Running tests…") until its reply arrives. The reply box
  stays put.
- While an agent works, Send becomes Queue (it reads your message after this
  turn), with Steer now to send it into the turn in progress. Each message
  says whether it was sent, queued or steered.
- A chat waiting on a question or a plan now shows as needs you, with the
  question.
- Usage: Claude and Codex limits in the menu-bar panel and the window, with
  Refresh for Claude.
- The menu-bar panel is glass, like the rest of macOS.

## 2.0.6

- Settings › Channels: set up Telegram (paste a bot token, link your chat by
  messaging the bot, send a test message) and Zoho Cliq, without the
  terminal. Saved tokens are never shown again.
- Settings › iPhone: pair Squeak for iPhone with a QR code and approve it on
  the Mac; see and remove paired phones.
- Updates download from sibhimanyu.github.io, which works on networks that
  stall GitHub's release downloads.

## 2.0.5

- Follows Squeak's design guide throughout: the approved duck (facing right),
  the brand yellow, red for "needs you", and plain sentence-case wording.
- Session rows lead with the chat's title, then repo and agent, then what the
  agent is doing right now. Groups: needs you, done, working, error, idle.
- Lucide icons everywhere, the same set as Conductor.
- The menu-bar duck is regenerated from the approved logo.
- Send is ink on light and duck yellow on dark; glass on the reply box, the
  answer rows and Send on macOS 26.
- Help › Report a problem… (⌥⌘R) sends feedback straight to the team.

## 2.0.4

- A new main window: a native three-column layout with a translucent sidebar
  (filters with counts, sources, service status), a session list whose rows say
  what each agent is doing right now ("Running tests", "Waiting for your answer"),
  and a conversation pane with Conversation and Activity tabs.
- Questions with lettered options show as large answer cards with a
  "Recommended" badge; one click sends the letter.
- Liquid Glass on macOS 26 for the reply box, answer cards and Send, with
  fallbacks on older macOS; Reduce Motion and Reduce Transparency are respected.
- The main window and Settings now open on a normal desktop instead of on top of
  another app's full-screen window. The popover and Quick message still appear
  over full screen.

## 2.0.3

- Opening the Squeak window from the menu-bar duck now gives Squeak the menu bar
  (it said "Finder" or whichever app was in front before).
- No more Keychain prompts: the key for the local message cache is now a private
  file beside the cache (0600), not a Keychain item that macOS asked about again
  after every update. The old cache is rebuilt once.

## 2.0.2

Updates install themselves, and Squeak behaves like a real app while its window is open.

- Updates install themselves (Sparkle 2). Squeak checks once a day, downloads a new
  version signed with Squeak's own key, and installs it when you quit or relaunch.
  "Check for Updates…" is in the app menu, the popover's gear menu and Settings,
  About; "Automatically check for updates" is a switch there. This replaces the old
  notice that only linked to the GitHub release.
- While the conversation window, Settings or Welcome is open, Squeak shows a Dock
  icon, appears in Cmd-Tab and has its own menu bar (About, Check for Updates…,
  Settings…, Edit, Sessions, Window, Help). When the last of them closes it goes
  back to the menu-bar duck alone; it never quits. The popover on its own does not
  change this. Clicking the Dock icon with no window open reopens the conversation.
- The build number now grows with every version (2.0.2 is 20002) so updates compare
  correctly.

## 2.0.1

A calmer redesign of every screen.

- New menu-bar icon: a crisp template duck, traced from the brand artwork, that
  follows light and dark menu bars; it shows a count when chats need you and
  dims when Squeak is offline.
- Popover: list-first, grouped as Needs you, Working, Recent and Earlier. A chat
  that needs you shows its question with one-tap answer chips and an inline
  reply. "All quiet" when nothing does.
- Window: a centred reading column; agent replies are plain prose, your
  messages sit on a soft fill; the question that needs you is marked in red with
  answer chips under it; a floating composer.
- Quick message is a Spotlight-style panel; Settings uses native tabs and
  grouped forms; onboarding is shorter and quieter.

## 2.0.0

First release of the native Squeak app for macOS (menu bar, macOS 14+).

What exists:

- A menu-bar popover and a conversation window listing your Conductor chats
  (and, through the Squeak service, Claude and Codex sessions in Terminal),
  grouped as pinned, active and recent, with search over session titles and
  cached messages.
- Conductor chats are read straight from Conductor's own database, read-only,
  so the list and a chat's full history work without the Squeak service.
- Sending a message to a Conductor chat goes through the Squeak service
  (already installed with Squeak 1.x), which types it into Conductor's window.
  If the service is down, sending is disabled and Settings says why.
- Messages render safe Markdown (headings, lists, quotes, code blocks, bold,
  italic, inline code). Links show their address as text and are never
  clickable; no HTML is interpreted.
- Quick message window with an optional global shortcut, drafts that are never
  sent automatically, and notifications that never contain message text.
- Settings › Connections shows each source honestly; Settings › About has
  "Copy diagnostics" (redacted: no message text, titles, paths, ids or tokens)
  and a switch for the update check.
- A daily check against GitHub for a newer release. It shows a notice with a
  link to the release page; it never downloads or installs anything.

Not done or not verified:

- The Swift relay (direct Conductor delivery without the Squeak service) is
  written and tested but not wired in.
- Approvals, attachments and Telegram/Cliq/iPhone channels stay in the Squeak
  service or are unsupported.
- A live send from this app, the global shortcut, notifications and onboarding
  have not been exercised end to end.
- The build is ad-hoc signed and not notarized; Gatekeeper warns on first open.
