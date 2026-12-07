# Squeak — Design & Brand Guidelines

> Version 2 · 2026-10-19 · brand Edition 01 adopted (see §12).
>
> This is the single reference for how every Squeak surface looks, moves and
> speaks: Squeak for Mac (the native menu-bar app), the mobile app, and the
> Telegram cards. It was written from what existed then — the duck's artwork,
> the old Electron panel (`desktop/renderer/duck.css`, since deleted), the card rules in
> `CLAUDE.md` — so it codifies rather than reinvents. Where it changes
> something that ships today, §12 lists the change.
>
> It has two layers. The **brand** — logo, brand colours, brand type, voice,
> mascot — comes from the brand kit in [`brand/`](brand/README.md), whose
> guidelines are `brand/guidelines/squeak-brand-guidelines.pdf`. The
> **product** — state colours, surfaces, components, motion — is defined
> here alone. Where the two meet (the duck yellow, the app icon), the brand
> value wins.

---

## 1. The brand

### Name and idea

**Squeak** watches every coding agent on your Mac and tells you, at a glance,
which ones need you. Its mascot is a **rubber duck** — the programmer's oldest
debugging companion, the thing you explain your problem to. Here the duck
explains the agents' problems to _you_.

One line: **Squeak is a pager for your coding agents, with a duck.**

The tagline is **Your agents. In view.** — two sentences, both full stops.

- **Audience:** people who run coding agents on their own machines and want
  to step away without losing the thread.
- **Job:** show which agent needs you, give enough context to decide, and
  carry the reply back to the right session.
- **The name:** a rubber duck sits beside the work and says nothing until it
  matters. Then it squeaks: one short, friendly sound that tells you
  something needs you.

The brand's three principles are **Calm** (quiet by default; interrupt only
when a person is needed, and never twice for the same thing), **Precise** (say
exactly what happened, what is waiting and where a reply will go) and
**Warm** (the mascot carries the charm, the words carry the clarity).

### Personality

| Squeak is                                         | Squeak is not                                           |
| ------------------------------------------------- | ------------------------------------------------------- |
| Calm. Silent until something needs you.           | A dashboard that wants attention for its own sake.      |
| Plain-spoken. Says what happened in a few words.  | Chatty, cute in its copy, or full of exclamation marks. |
| Trustworthy. Never cries wolf; "done" means done. | Optimistic about state it cannot verify.                |
| Warm, through the duck and only the duck.         | Playful everywhere. The UI itself is an instrument.     |

The division of labour is the core of the brand: **the duck carries the
emotion, the interface carries the facts.** The duck can hop, sleep and panic.
The list under it never does.

### Design principles

1. **Quiet until it matters.** Colour means state. Anything that is not
   telling you about state is neutral grey. If everything is fine, the screen
   should be nearly monochrome with one sleeping or bobbing duck.
2. **"Needs you" outranks everything.** A blocked agent is the reason Squeak
   exists. It gets the amber glyph and card edge, the only badge, the only interruption.
3. **Two seconds to understand.** Every surface is designed for a glance: a
   lock-screen notification, a menu-bar peek, a phone pulled from a pocket.
   Which agent, what it did, what it needs — in that order, then stop.
4. **The agent's own words.** What an agent said it did is more useful than
   any label we invent. Show it, stripped of markdown, cut at a sentence.
5. **Every surface agrees.** The duck, the app, the phone and Telegram read
   the same state from the same place (`/state`, computed server-side). No
   surface decides anything on its own, so no two can disagree.
6. **Never claim what you cannot prove.** If a reply may or may not have been
   sent, say so. If a session is unpriced, show no price. An honest "unknown"
   beats a confident guess.

---

## 2. Surfaces

| Surface                                            | Role                                                                                 | Density                            | Theme                           |
| -------------------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------- | ------------------------------- |
| **Squeak for Mac, menu bar** (native, ships today) | Ambient status. The duck mark in the menu bar; a glass panel on click.               | Very low                           | System glass over any wallpaper |
| **Squeak for Mac, window** (native, ships today)   | The home of Squeak: see all work, read the full message, reply and decide, Settings. | Medium                             | Follows system, dark first      |
| **Squeak for iPhone / Android** (later)            | Guide agents away from the desk: answer decisions, reply, review diffs.              | Low per screen, deep by navigation | Follows system                  |
| **Telegram cards** (ships today)                   | Push notifications with one-tap answers.                                             | Three lines                        | Telegram's own                  |

The Mac window is the full picture; the menu-bar duck is its ambient face; the phone
and Telegram are remote hands. They share one visual language so that
"working", "needs you" and "done" look the same everywhere.

---

## 3. Colour

### 3.1 Brand colours — the duck

_Thread ducks (§6.5) are tinted from the pond palette by thread id; those 11 hues all stay outside the duck band and are never a state colour._

From the brand kit (`brand/tokens/`), taken from the approved logo, so the
logo, the app icon and the UI are the same yellow. RGB first; the kit's CMYK
values are an uncalibrated conversion, not print-certified.

| Token          | Brand name  | Hex       | Use                                                                                                            |
| -------------- | ----------- | --------- | -------------------------------------------------------------------------------------------------------------- |
| `duck`         | Duck Yellow | `#FFDA1A` | The duck. Primary action fill on dark. Highlights in brand material. A fill, never text on a light ground.     |
| `duck-wing`    | —           | `#FFC812` | The wing shade in the artwork. Pressed/hover state of a duck-filled control.                                   |
| `beak`         | Bill Orange | `#FF972E` | The bill, and rare warm accents in brand material. Never a UI colour (it would read as a warning), never text. |
| `duck-outline` | Ink         | `#18191B` | The duck's contour lines; text/icons placed _on_ duck yellow.                                                  |
| `duck-text`    | —           | `#8A5A00` | Yellow-family text or links on light backgrounds, where `duck` is unreadable.                                  |

**Brand neutrals** are for brand material only — the guidelines, the site,
slides, social cards, documents. The product keeps the zinc neutrals of §3.2.

| Brand name   | Hex       | Use                                             |
| ------------ | --------- | ----------------------------------------------- |
| Ink          | `#18191B` | Text, dark grounds, the logo's dark ground      |
| Paper        | `#F8F7F3` | The default warm ground for pages and documents |
| White        | `#FFFFFF` | Cards on Paper                                  |
| Slate        | `#62656D` | Secondary text on light (5.44:1 on Paper)       |
| Line         | `#DCDDD8` | Dividers on light, decorative only              |
| Dark Surface | `#242629` | Raised ground on dark                           |
| Dark Muted   | `#ACAFB5` | Secondary text on dark (6.90:1 on Dark Surface) |

Balance in a brand composition: Paper and White 45%, Ink 30%, Duck Yellow
12%, Slate and Line 10%, Bill Orange 3%.

**Yellow and orange belong to the duck.** No state, warning or error may use
them: next to a yellow duck, a yellow "error" reads as brand decoration, not
as a problem.

**One exception: `warning` amber** (owner's decision, 2026-11-09). A single
token, `warning` (`#E0A030` dark, `#A16207` light, 38° hue, darker and less
saturated than `duck`'s 49°), marks a decision waiting on the person: the
`triangle-alert` glyph of an approval or a plan, a card's 3pt left edge, and the
duck's attention count (the menu-bar count too, where the platform lets it take colour; the Mac's template mark cannot). It is a **thin glyph stroke, an
edge or a count's digits only: never a dot, a fill or body text.** It stays
apart from the duck by shape (a triangle, an edge), never a dot. `duck` `#FFDA1A`
and `beak` `#FF972E` stay brand-only.

**One exception: the duck's light** (owner's decision, 2026-10-20). The Mac's
Quick message pill has a soft warm glow spilling from under its bottom edge,
`duck` at the centre shading to `beak` at the sides, heavily blurred and gone
within ~120pt (about 40% strength at rest). It is brand light, never a state:
it brightens and breathes only while a message sends, is still under Reduce
Motion, and absent under Reduce Transparency.

### 3.2 Neutrals

Zinc, as today. Dark is the primary theme — the panel floats over arbitrary
wallpaper and the menu bar is dark on most setups — with a full light theme
for the apps.

| Token               | Dark                                   | Light                                     | Use                                                                |
| ------------------- | -------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------ |
| `bg`                | `#09090B`                              | `#F4F4F5`                                 | Window / screen canvas                                             |
| `surface`           | `#18181B`                              | `#FFFFFF`                                 | Panels, cards, list backgrounds                                    |
| `surface-raised`    | `#27272A`                              | `#FFFFFF` + border                        | Hovered row, popovers, sheets                                      |
| `panel-glass`       | `rgba(24,24,27,0.40)` over macOS glass | `rgba(255,255,255,0.45)` over macOS glass | The floating duck panel, over the system's own popover material    |
| `panel-translucent` | `rgba(24,24,27,0.92)`                  | `rgba(255,255,255,0.88)`                  | The duck panel where there is no system glass (captures, fallback) |
| `line`              | `rgba(255,255,255,0.08)`               | `rgba(0,0,0,0.08)`                        | Dividers, borders                                                  |
| `ink`               | `#F4F4F5`                              | `#18181B`                                 | Primary text                                                       |
| `muted`             | `#A1A1AA`                              | `#52525B`                                 | Secondary text: meta lines, counts                                 |
| `subtle`            | `#71717A`                              | `#71717A`                                 | Idle dots, disabled, placeholder                                   |

**Mac neutrals: Squeak's own warm, opaque scale** (rebuilt 2026-11-13; the earlier values were borrowed from another product and are gone). **Method:** every neutral is one OKLCH colour at a single hue, 70°, the warm side of the duck's yellow family, and a single faint chroma, 0.009, so the greys carry a trace of the duck's warmth and nothing else (Ink `#18191B` is the brand's own dark, but cool; the product's dark wants to be warmer and softer than a brand ground). Only lightness changes, and it is chosen per role: dark window L 0.175, sidebar, composer and `surface` 0.215, card and hover 0.255, pressed 0.30, text 0.93 / 0.74 / 0.57; light window white, sidebar 0.975, hover 0.94, pressed 0.915, text 0.27 / 0.50 / 0.62. The ramp script is `.context/colours/ramp.py`. The workbench window is **opaque**: no behind-window material, no tint, no navy wash (Settings › Window appearance is gone; `panel-glass` and `panel-translucent` belong to the menu-bar panel only). The duck yellow stays the only accent.

| Mac token                 | Dark      | Light              | Use                                                                 |
| ------------------------- | --------- | ------------------ | ------------------------------------------------------------------- |
| `bg`                      | `#13100C` | `#FFFFFF`          | The centre canvas, opaque                                           |
| `sidebar`                 | `#1C1915` | `#FCF7F1`          | Sidebar, inspector, composer                                        |
| `surface`                 | `#1C1915` | `#FCF7F1`          | Composer, the person's bubble, muted fills, code                    |
| `surface-raised`          | `#26221E` | `#FFFFFF` + `line` | Cards, popovers, sheets, approval cards                             |
| `selected`                | `#26221E` | `#F1ECE6`          | Selected row (a filled rounded pill), hover, an inline-code chip    |
| `selected-strong`         | `#312D29` | `#E7E2DD`          | The strongest fill (pressed, a drag target)                         |
| `ink`                     | `#ECE7E2` | `#292622`          | Primary text                                                        |
| `muted`                   | `#AFAAA5` | `#67625E`          | Secondary text                                                      |
| `subtle`                  | `#7B7772` | `#8A8580`          | Meta, placeholders, idle (the faintest level; decorative text only) |
| `line`                    | white 10% | `#E7E2DD`          | Hairlines and 1pt borders                                           |
| `line-strong`             | white 20% | `#14100F` 10%      | Input borders, a hovered handle                                     |
| `working` (diff add)      | `#4ADE80` | `#16A249`          | Diff additions                                                      |
| `negative` (diff removed) | `#F87272` | `#DC2828`          | Failure, Stop, diff removals                                        |

Three levels of text (`ink`, `muted`, `subtle`) are the whole scale: a fourth would only be a quieter grey that fails contrast. The menu-bar panel's base is `rgba(36,33,30,…)` over glass, unchanged. Measured on the new scale: `ink` / `muted` on `bg` 15.44 / 8.23, on `surface` 14.25 / 7.60, on `surface-raised` 12.85 / 6.85 (dark; primary at least 7:1, secondary at least 4.5:1); `subtle` 4.27 / 3.94 / 3.55 (decorative only); light `ink` / `muted` on white 15.06 / 6.03, on `surface` 14.14 / 5.66, `subtle` 3.65 / 3.43.

Note that `muted` differs by theme: zinc-400 is only **2.56:1** on white and
fails as text, so light mode uses zinc-600.

### 3.3 State colours — the heart of the system

Every agent is in one of a few states, and each has one mark, the same on every surface (Conductor's own glyphs: a grey loader, an alert triangle, a question bubble). A list never writes the state; it shows the mark, and the words live in the tooltip and VoiceOver. Colour is never the only signal: the marks differ in shape.

| State                       | Mark (Lucide where it is an icon)         | Dark                                              | Light      | Motion                     | Telegram glyph | Duck mood         |
| --------------------------- | ----------------------------------------- | ------------------------------------------------- | ---------- | -------------------------- | -------------- | ----------------- |
| Working                     | `TideGlyph` (SqueakIcons, §8.1) | `working` | `working` | random twinkling pixels, 15 fps | 🟢             | `working`         |
| Waiting on background tasks | the same glyph, quiet variant | `muted` | `muted` | same frames, a 3 s cycle   | 🟢             | `working`         |
| Waiting for your approval   | triangle-alert (`StatusMark`) | `warning` | `warning` | none in lists; duck wobble | 🔴             | `needs_you`       |
| Plan ready for your review  | triangle-alert (`StatusMark`) | `warning` | `warning` | none in lists; duck wobble | 🔴             | `needs_you`       |
| Waiting for your answer     | triangle-alert (`StatusMark`) | `warning` | `warning` | none in lists; duck wobble | 🔴             | `needs_you`       |
| Failed                      | `circle-x` (`StatusMark`) | `negative`                                        | `negative` | none                       | 🟣             | none              |
| Finished, not opened        | none: title semibold | `done`                                            | `done`     | none                       | ✅             | `celebrating` 45s |
| Finished and read, idle     | none (the age)                            | n/a                                               | n/a        | none                       | ⚪             | `idle` / `asleep` |
| Offline                     | none on rows                              | `offline`                                         | `offline`  | none                       | n/a            | `offline`         |

| Token      | Dark      | Light     | Use                                                                                                                                                                                                 |
| ---------- | --------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `warning`  | `#E0A030` | `#A16207` | An approval's or a plan's triangle, a card's left edge, the duck's attention count. Never a dot, fill or body text (§3.1).                                                                          |
| `negative` | `#F87171` | `#DC2626` | A failed chat's circle-x, error text, the Stop button, a destructive Deny, a diff removal. (Was `needs-you`.)                                                                                       |
| `working`  | `#4C8DFF` | `#1D4ED8` | A chat at work: the stream glyph's travelling brightness wave, a working mark. Ocean blue (2026-11-12). Dark 4.56 to 5.87:1 on `bg`, `sidebar`, `surface`, `selected`; light 5.79 to 6.70:1.                        |
| `done`     | `#FFDA1A` | `#8A5A00` | Unread (finished, not opened yet): the dot, the duck's unread count. The duck's yellow on dark; `duck-text` on light, since `duck` is 1.37:1 on white. Dark 10.63 to 13.69:1, light 5.12 to 5.93:1. |
| `success`  | `#4ADE80` | `#16A249` | A diff addition, a check, an "on" switch. Green never marks a chat's state. (Was `working`.)                                                                                                        |
| `info`     | `#38BDF8` | `#0369A1` | Links and neutral confirmation. (Was `done`'s blue.)                                                                                                                                                |
| `idle`     | `#71717A` | `#71717A` | Idle, disabled.                                                                                                                                                                                     |
| `offline`  | `#52525B` | `#A1A1AA` | The duck and the footer when Squeak is not running.                                                                                                                                                 |

- The violet `error` token is retired (the duck's own `needs_you` pulse stays); failures are red (`negative`) and are not pushed. Red marks failure and the destructive, never "waiting": a screen with nothing failed has none.
- **Working is ocean blue; unread is the duck's yellow (owner decision, 2026-11-12, replacing finished-is-blue of 2026-11-09 and green working).** Water means work: the stream dot-grid glyph and every working mark draw from `working`, a blue (`#4C8DFF` / `#1D4ED8`) well apart from `info` sky, `success` green, `warning` amber and `negative` red. A yellow dot is something new for you: unread is `done`, the duck's own yellow (`duck-text` on light). This amends the rule that the duck's yellow marks unread only: **yellow marks unread and nothing else** (the primary button and the selected-pond accent stay brand, not state). The stream glyph moves (§8.1, "Stream glyph"; the old three-line waves icon is retired, 2026-11-15): working is a soft brightness wave through its dots, needs-you and error are steady. **No coloured dots for chat state (owner, 2026-11-16):** unread is the title's semibold weight, waiting is the `triangle-alert` glyph, working the tide, failed `circle-x`; a list has no coloured dot at all.
- A state colour appears on the mark, the badge, or a card's left edge, never as a fill and never on body text. Cards: 3pt `warning` edge for an approval or a plan, `subtle` for a question; a failed chat has no card.
- Order is never state: lists are newest first by last activity, and a chat does not move because its state changes. One exception (owner, 2026-11-26): the Pond Dashboard's Ducks list puts the Ducks that are working first, then the rest most recent first, with Closed folded at the end (section 8.12).
- Only one badge colour at a time on the duck: `warning` count if an approval or a plan waits on you, else `muted` for a question alone, else `done` (yellow) count of unread finishes, else none. The menu-bar mark is a template (black, tinted by macOS), so on the Mac its count stays monochrome; the floating duck's sprite carries no badge.
- **Priority** where a row stands for several chats (a folded project or stream): waiting, failed, finished-unread, working.
- **Unread** is the person's own record on this Mac: a chat is unread from a finished turn until it is opened, keyed by the turn's end, so a new finish makes it unread again. An offline Squeak is not a row mark; it stays on the duck and the footer ("Squeak is not running").
- Colour-blind check (Machado matrices, full severity): a red and an amber triangle become the same yellow-brown under deuteranopia, which is why failed is a `circle-x`, not a triangle.

### 3.4 Measured contrast

All values are WCAG 2 contrast ratios, computed, not estimated. Text needs
4.5:1, large text and non-text indicators 3:1.

| Pair                                                      | Ratio                               | Passes                               |
| --------------------------------------------------------- | ----------------------------------- | ------------------------------------ |
| `ink` on `surface` (dark)                                 | 14.25                               | AAA                                  |
| `muted` on `surface` (dark)                               | 7.60                                | AA                                   |
| `muted` on `surface-raised` (dark)                        | 6.85                                | AA                                   |
| `subtle` on `surface` (dark)                              | 3.94                                | non-text / large only                |
| `ink` on `surface` (light)                                | 14.14                               | AAA                                  |
| `muted` on `surface` (light)                              | 5.66                                | AAA                                  |
| `muted` on `bg` (light)                                   | 6.03                                | AAA                                  |
| `ink` (zinc-900) on `duck`                                | 12.90                               | AAA — text on a duck-yellow button   |
| `duck-outline` on `duck`                                  | 12.81                               | AAA                                  |
| `duck` on `surface` (dark)                                | 12.90                               | AAA                                  |
| `duck` on white                                           | **1.37**                            | **fails — never do this**            |
| `duck-text` on white                                      | 5.93                                | AA                                   |
| `negative` / `done` / `idle` on `surface`, dark           | 5.79 / 8.27 / 3.67                  | all ≥ 3:1                            |
| `negative` / `done` / `idle` on `surface`, light          | 4.83 / 5.93 / 4.83                  | all ≥ 4.5:1                          |
| `warning` on Mac `surface` `#24211E` / `selected`, dark   | 7.05 / 5.68                         | non-text ≥ 3:1                       |
| `warning` on white / `bg` / `sidebar` / `selected`, light | 4.92 / 4.48 / 4.13 / 3.73           | non-text ≥ 3:1 (a glyph, never text) |
| `muted` loader on Mac `surface` / `selected`, dark        | 6.25 / 5.04                         | AA                                   |
| Mac `ink` / `muted` / `subtle` on `bg`, dark              | 15.44 / 8.23 / 4.27                 | AAA / AAA / AA                       |
| Mac `muted` / `subtle` on `surface`, dark                 | 7.60 / 3.94                         | AAA / large and non-text only        |
| Mac `ink` / `muted` / `subtle` on `bg`, light             | 15.85 / 6.94 / 5.11                 | AAA / AAA / AA                       |
| Mac `muted` / `subtle` on `surface` (white), light        | 7.55 / 5.56                         | AAA / AA                             |
| Mac `muted` / `subtle` on `sidebar` / `selected`, light   | 6.41 / 4.73 and 5.75 / 4.24         | AA / AA and large (selected)         |
| quiet loader (`muted` at 70%) on `surface` / `selected`   | about 3.8 / 3.1 (dark), 3.7 (light) | non-text ≥ 3:1                       |

### 3.5 Pond tint

The open pond's accent (the logo's vivid colour, `PondAccent`, 3:1 on the card) shows as a faint wash where the person
is working. Maths in `SqueakMacCore/Ponds/PondWash.swift` (tested): the accent laid over the neutral ground at a role's
opacity, lowered until `ink` and `muted` stay 4.5:1 on the result. Body text is never tinted; a surface with no pond keeps
its neutral.

The wash at the top is one static surface behind the centre column and the right rail, from the window's very top
(under the unified title bar) down 160pt (`PondWash.topFadeHeight`, twice the bar plus tab strip), eased by smoothstep
(`PondWash.stops`) so it has no band and no visible end. The sidebar keeps its own material.

**The colour is the logo's own.** "From the logo" offers up to three real colours (`LogoColours`: opaque pixels grouped,
white, black, grey and anti-aliased edges ignored; the most vivid first, then by prominence), shown exactly as they are and
stored as `#rrggbb` (older `hue:` and named values still read). Everything derived starts from that colour: the accent
(underline, mark, wash) keeps its hue and saturation and moves only its value, as little as the 3:1 contrast on the card
needs (a lime darkens to a readable lime-green on light; a deep green lightens on dark; saturation gives way only when value
alone cannot reach it); the soft tile fill keeps its hue and a fixed share of its saturation. A logo colour in the duck's
band is kept as it is: it is the pond's own, and the pond tint is never a state.

| Role                                     | Light | Dark | Over                       |
| ---------------------------------------- | ----- | ---- | -------------------------- |
| Selected thread row (sidebar)            | 10%   | 12%  | `selected`                 |
| Open pond's header row (sidebar)         | 8%    | 10%  | `selected`                 |
| Workbench top (header and tab strip)     | 6%    | 8%   | window ground, fading out  |
| Selected tab's 2 pt underline            | 100%  | 100% | the accent itself, not ink |
| Composer focus ring (1.5 pt, on focus)   | 45%   | 55%  | `line`                     |


---

## 4. Typography

Two sets, one per layer. **Brand material** uses the brand typefaces, bundled
with their licences in `brand/fonts/`. **The product** uses system fonts:
Squeak sits beside the user's editor, terminal and Conductor, and a custom
typeface there would make it the odd one out.

### 4.1 Brand type

| Family             | Role                                  | Weights  | Fallback                    |
| ------------------ | ------------------------------------- | -------- | --------------------------- |
| **Figtree**        | Wordmark, headings, editorial display | 400–700  | Avenir Next, `system-ui`    |
| **Inter**          | Body copy                             | 400–700  | SF Pro Text, Helvetica Neue |
| **JetBrains Mono** | Labels, names and figures             | 400, 500 | SF Mono, Menlo              |

Roles are fixed: Figtree speaks, Inter explains, JetBrains Mono labels. All
three are SIL OFL 1.1.

| Style    | Spec (size / line, tracking)             | Sample                                                              |
| -------- | ---------------------------------------- | ------------------------------------------------------------------- |
| Display  | Figtree 700 · 96 / 100 · −2%             | Your agents.                                                        |
| Headline | Figtree 700 · 56 / 60 · −1%              | Calm, clear, useful                                                 |
| Title    | Figtree 600 · 32 / 40 · 0%               | Which agent needs you                                               |
| Body     | Inter 400 · 22 / 32 · 0%                 | Squeak gathers every question from your agents into one calm inbox. |
| Label    | JetBrains Mono 500 · 16 / 20 · +8%, caps | EDITION 01 · OCTOBER 2026                                           |

Setting type:

- **Sentence case** for headlines and titles. Capitals only in the mono label
  style.
- **Tight display, open labels.** Track display sizes in, never out; mono
  labels open up to +8%.
- **Comfortable measure.** Body copy runs 45 to 75 characters a line, left
  aligned, never justified.
- **One weight step.** Contrast comes from size first; pair 700 headings with
  400 body, nothing between.
- **Mono means data** — labels, names and figures, never sentences.
- **The wordmark is not a text style.** "Squeak" in the logo is a fixed asset
  (Figtree Bold, −1% tracking). Do not restyle it or set headings in it; in
  running copy, write Squeak in sentence case.

### 4.2 Product type

| Role                         | Apple                    | Android / web fallback      |
| ---------------------------- | ------------------------ | --------------------------- |
| Interface                    | SF Pro (`-apple-system`) | Roboto, `system-ui`         |
| Code, paths, branches, diffs | SF Mono (`ui-monospace`) | JetBrains Mono, `monospace` |

Scale:

| Token      | Size / line | Weight   | Use                                                                                                                                                                             |
| ---------- | ----------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `display`  | 28 / 34     | 700      | Mobile screen titles only                                                                                                                                                       |
| `title`    | 20 / 26     | 600      | Window and sheet titles                                                                                                                                                         |
| `heading`  | 15 / 20     | 600      | Section headers, card headings                                                                                                                                                  |
| `body`     | 13 / 19     | 400      | Default text (desktop); 16/22 on mobile                                                                                                                                         |
| `reading`  | 15 / 24     | 400      | Agent text in the Mac transcript (§8.10). Job: the thing read for hours. 15 over 14 because a 880 column at 14pt set ~110 characters a line; 15/24 keeps the 1.6 rhythm and ~95 |
| `label`    | 13 / 18     | 550      | Session names, button labels                                                                                                                                                    |
| `meta`     | 11 / 15     | 400      | Meta lines: agent · state · age · ctx                                                                                                                                           |
| `footnote` | 12 / 16     | 400      | The transcript's own small line: a turn's footer, the running time (12 reads at arm's length where 11 does not; lists keep `meta`)                                              |
| `code`     | 12 / 18     | 400 mono | Paths, branches, diff lines                                                                                                                                                     |

Rules:

- **Numbers that change use tabular figures** (`font-variant-numeric:
tabular-nums`): counts, diffstats, percentages, ages. A ticking count must
  not make the row shimmer.
- Session names are `repo · branch`, the branch in the same face (not mono) —
  it is a name here, not code. Paths and diffs are mono.
- Truncate from the **start** for paths (`…/renderer/duck.css`), from the
  **end** for prose. Never truncate a message that is the point of the screen;
  split it (Telegram's 4096-character cap included).
- Sentence case everywhere. No all-caps labels in the product (the mono
  label style of §4.1 is for brand material).
- Mobile respects Dynamic Type / font scale; layouts must survive 200%.

---

## 5. Space, shape and depth

### Spacing

A 4pt grid: `2, 4, 8, 12, 16, 24, 32, 48`. Rows breathe at 8–10pt vertical;
panels pad at 14–16pt. Density is desktop-first: a 13pt list with 9pt row
padding, as today.

### Radius

| Token            | Value | Use                                                  |
| ---------------- | ----- | ---------------------------------------------------- |
| `radius-panel`   | 16    | Floating panel, sheets, desktop window content areas |
| `radius-card`    | 12    | Cards, decision cards, grouped lists                 |
| `radius-control` | 8     | Buttons, inputs, segmented controls                  |
| `radius-chip`    | 6     | Chips, small tags                                    |
| `radius-round`   | 999   | Dots, badges, avatar-like marks                      |

### Depth

Dark UIs show depth with **borders and blur**, not heavy shadows. One `line`
border on every surface; one shadow token, used only by things that float over
other apps:

- `shadow-float`: `0 18px 50px rgba(0,0,0,0.45)` — the duck panel, popovers.
- The duck itself: `drop-shadow(0 6px 10px rgba(0,0,0,0.35))`.

Nothing inside a window gets a shadow.

**Glass in the native apps** (owner's decision, 2026-10-19). On macOS 26 and
iOS 26 the reply composer, the decision card's option rows and the Send
button sit on Liquid Glass (`.glassEffect`, regular variant; Send is the
prominent glass button filled with `duck`, per §8.9). Sidebars, toolbars,
navigation bars and popovers use the system's own glass. On earlier systems
they fall back to the system's regular material; with Reduce Transparency on,
to the opaque `surface` / `surface-raised` tokens. Glass never carries state
colour and never sits behind the duck.

---

## 6. The duck and iconography

### 6.1 The logo

The logo is the **sleepy-eyed duck**: facing right, a Duck Yellow body with
an Ink contour, a single wing shade, a Bill Orange bill, a half-lidded eye
and a tiny eyebrow. The approved artwork is
`brand/logo/source/squeak-duck-approved-source.png`, kept unmodified; the
vectors in `brand/logo/svg/` are traced from it. It has one expression and is
never redrawn — crop the master instead.

| Variant    | Size         | What changes                                   | File                           |
| ---------- | ------------ | ---------------------------------------------- | ------------------------------ |
| Full       | 48 px and up | Everything: eye, eyebrow, smile, wing contour  | `squeak-duck-full-color`       |
| Compact    | 24 to 47 px  | Wing simplified, catchlight removed            | `squeak-duck-compact`          |
| Silhouette | 16 to 23 px  | Head and bill only — a mark, not the full logo | `squeak-duck-silhouette`       |
| Mono       | any          | One flat colour: Ink on light, Paper on dark   | `squeak-duck-mono-{ink,paper}` |

Minimum print sizes, as a starting point to proof: full 12 mm, compact 8 mm,
silhouette 5 mm. The symbol's width : height is 1.16056.

**Lockups.** Horizontal (headers, documents, toolbars): gap 0.18 × symbol
height, wordmark size 0.60 × symbol height, baseline 0.74 × symbol height
below the symbol's top. Stacked (square or narrow spaces): gap 0.14 × symbol
height, wordmark size 0.62 × symbol width, centred. Symbol only for avatars,
app icons and favicons where the name is nearby. Files:
`squeak-lockup-{horizontal,stacked}-{ink,paper}`; `ink` files go on light
grounds, `paper` files on dark.

**Clear space** is x = ¼ of the mark's total height on all four sides,
measured from the outermost contour. Keep text, edges and other graphics out.

**Grounds.** On Paper or White by default; on Ink for dark; mono Ink on Duck
Yellow. A monochrome mark needs at least 3:1 against its ground, and every
ground is flat — never a photo or pattern.

**Never:** stretch, rotate, recolour, lower the contrast (yellow on yellow),
crowd the clear space, or add effects (shadow, glow, outline). Never place a
PNG on a baked-in square.

**Applications.**

- _App icon:_ the full duck, about 65% of the canvas width, centred on Ink,
  on a square 1024 px canvas with no baked mask. Platform masks (rounded
  square, Mac tile, circle) come from each platform's own template.
- _Avatar:_ circle crop on Ink; compact variant below 48 px.
- _Social card_ (1200 × 630) and _title slide_ (16:9): the tagline in
  Figtree, the duck large on one side, the wordmark once.

### 6.2 Mascot and imagery

- One mascot moment per page, screen or layout. Flat brand colours on Paper,
  White, Ink or Dark Surface.
- No new emotions, props or costumes on the logo; no off-model redesigns or
  alternate poses. The in-app moods below are the one sanctioned set.
- Never use the duck as a pattern, bullet or decoration. Two exceptions: the **thread duck** (§6.5), the unaltered template duck tinted as a thread's identity, and the
  website hero's interactive duck pile (`website/ducks.js`), a heap of the
  unaltered logo duck you can push around. It stays inside the hero stage and
  appears nowhere else.
- Imagery is flat colour, the duck and plenty of space. Honest work over
  staged scenes; no stock photos of people at laptops.

### 6.3 The duck in the app

In the product the duck is a character with moods: the same rubber duck, a
round body, an outline (`duck-outline`), flat yellow with a single wing
shade, an orange beak, facing right. It is the only illustrated element in
Squeak.

| Mood          | When (computed in `src/fleet/duck-mood.ts`) | Artwork                    | Motion             |
| ------------- | ------------------------------------------- | -------------------------- | ------------------ |
| `asleep`      | Nothing active at all                       | Eyes shut, drifting "z z"  | Slow bob, 5.0s     |
| `idle`        | Sessions open, none doing anything          | Neutral, eyes open         | Gentle bob, 3.4s   |
| `working`     | At least one agent mid-turn                 | Focused brow               | Quick bob, 1.1s    |
| `celebrating` | Something finished in the last 45s          | Happy, sparkles            | Hop, 0.55s springy |
| `needs_you`   | Something is blocked on you                 | Wide eyes, alert ring      | Alarm wobble, 0.6s |
| `offline`     | Squeak itself is unreachable                | Greyed (`grayscale` + dim) | Still              |

Rules:

- **One mood duck per screen.** The mood duck is a character, not a bullet point. The thread duck (§6.5) is a different thing: a row's identity mark, the one sanctioned list icon.
- The duck always faces **right**, toward the content it is reporting on.
- Mood priority is fixed: needs you > celebrating > working > idle > asleep.
- New moods need new artwork in the same style (outline weight, flat fills,
  single shade). Never recolour the duck to show state — state has its own
  colours (§3.3); the duck shows _mood_.
- The app icon is the logo (§6.1) on Ink. No text, no gradients.
- The menu-bar mark is the monochrome outline in
  `brand/logo/png/duckTemplate.png` (a template image, so macOS tints it),
  generated from the duck artwork by `brand/logo/make-tray-icon.py` — its
  silhouette with the eye, wing and beak lines cut out — so it is always the
  same duck. Never hand-draw it.

### 6.5 The thread duck

Owner's decision (2026-11-11): every thread is a duck in its own colour. It is
the thread's leading icon, so a thread is recognisable at a glance in every
list, on the Mac and the iPhone alike.

- **Artwork:** the brand's template duck, `brand/logo/png/duckThread.png`
  (128 px, the silhouette with the eye, wing and beak lines cut out, generated
  by `brand/logo/make-tray-icon.py` from the approved logo, the same source as
  `duckTemplate.png`). Drawn as a template image and tinted; never redrawn,
  traced or given effects. The iPhone carries it as the `thread-duck` image set.
- **Colour:** automatic and stable, from the thread's id (the fleet key / host
  session id): FNV-1a over the id's UTF-8 bytes, 32-bit, modulo 11, into the
  pond palette (red, coral, lime, green, teal, cyan, blue, indigo, violet,
  purple, pink; hues in `PondColours`, none in the duck band, §3.1). Tint is
  HSB at that hue: saturation 0.70 and brightness 0.80 in light, 0.55 and 0.95
  in dark. `ThreadDuck` in SqueakMacCore and SqueakCore share the hash and
  assert the same five test vectors.
- **Size (the duck's width, square):** Mac sidebar row 18pt, pond page row
  22pt (in its 32pt tile), chat tab 16pt, menu-bar panel row 16pt, thread view
  header 20pt; iPhone row 28pt (24pt inside a project, 36pt in Recent).
- **Agent badge:** the Claude or Codex mark, half the duck's width, at the
  duck's bottom-right corner, offset 12% of the duck outwards, on a `surface`
  disc. A Conductor chat's marker is the same size at the top-right corner
  (a row may instead keep the marker after the title).
- **Duckling:** a subagent in a background list is the same duck at 70% of its
  parent's size, in the parent thread's colour, with no badge.
- **State marks do not change:** the working glyph, waiting triangle, question,
  failed and unread dot stay where §8.1 puts them; the duck's colour is never
  a state (§3.3), and it is decorative to VoiceOver (the title is beside it).

### 6.4 Icons

[Lucide](https://lucide.dev), 1.5px stroke, 16px in lists and 20px in
toolbars, `muted` colour by default — the same set Conductor uses, so the two
apps feel related. Icons accompany words; an icon alone is only acceptable for
universal actions (close, back, more) and must carry an accessible label.
The native Mac and iPhone apps use Lucide too, not SF Symbols (owner's
decision, 2026-10-19): the same SVGs, drawn as vector shapes at the same
1.5px stroke from the shared `icons/` package.

---

## 7. Motion

Motion tells you something changed. It is never decoration — except for the
duck, whose motion _is_ its mood.

| Token             | Duration  | Easing               | Use                                                   |
| ----------------- | --------- | -------------------- | ----------------------------------------------------- |
| `motion-quick`    | 120ms     | ease-out             | Hover, press release, small toggles                   |
| `motion-standard` | 200ms     | ease-out             | Panels, sidebar, tab insert/remove, popovers, lists   |
| `motion-emphasis` | 320ms     | ease-out             | Sheets and onboarding only                            |
| `motion-none`     | 0         | none                 | Streaming text, timers, scroll-follow, per-frame data |
| Tide (working)    | 15 fps    | continuous, no loop  | `TideGlyph`: random twinkling pixels fading out to every edge, a seed per instance; under Reduce Motion the non-pixel `loader-circle` icon, never a frozen glyph |
| Tide (quiet)      | 15 fps    | 70% opacity          | A chat waiting on background tasks                    |
| Pulse (needs you) | 1.0s loop | ease-in-out          | Duck only, never a list                               |

Rules:

- **One namespace.** The Mac app writes `Motion.quick`, `.standard`, `.emphasis` or `.none` (`macos/Sources/SqueakMac/Motion.swift`,
  values in `SqueakMacCore/Model/MotionTokens.swift`); a test fails on any raw `.spring(`, `.easeOut(duration:` or
  `.easeInOut(duration:` elsewhere. No springs.
- **Instant feedback.** Every button, row, tab and chip shows its pressed state on the same frame (no animation on
  press-down) and eases back at `motion-quick` on release; hover fades at `motion-quick`.
- **Never animate what changes many times a second** (streaming text, timers, scroll-follow), and never a frame size of
  the transcript: animate opacity, offset or scale on fixed-size containers. A panel collapse animates the panel's own
  height; the transcript column keeps its width.
- A message arriving while the chat is followed fades in with a rise of at most 6 pt; history loads and paging never animate.
- **Reduce Motion** is read in one place: movement becomes opacity-only and every duration drops to at most `motion-quick`.
- Rows entering or leaving the list animate height and opacity together at
  `motion-standard`; a row changing state cross-fades its dot, it does not move.
- Panels open from the duck (scale from its corner), and must not make the
  duck jump — the window grows around a fixed duck (see `CLAUDE.md`).
- **Pane toggles (workbench, §8.10):** the sidebar and the inspector open and close at `motion-standard` (200ms ease-out):
  the pane slides on its own edge at a fixed width (the window clips it, so its content never reflows mid-slide) and
  its toggle travels with that edge. Under Reduce Motion the pane crossfades and the toggle jumps.
- **Reduced motion:** the tide glyph becomes the `loader-circle` icon (never a frozen frame) and the pulses become still marks, the duck stops bobbing and
  switches sprite only, panels fade instead of scaling. All state must remain
  readable with zero motion.

The marketing website (`website/`) is a brand surface, not the app. There
motion may be expressive: scroll scenes, a WebGL backdrop, the duck pile.
It is still never the only carrier of meaning, and every scene has a
reduced-motion and no-JavaScript version that shows the same content still.

---

## 8. Components

### 8.1 Status mark

The mark occupies a fixed 28×16pt slot at the row's trailing edge, the age's place: the age shows when there is no mark. **The one working glyph is `TideGlyph`** (SqueakIcons, shared by Mac and iPhone): a cloud of randomly twinkling square pixels, wider than tall, in `working` (`muted` or `ink` where a call site was grey: busy buttons, tool rows). **Tide glyph pitch (owner, 2026-11-16: every glyph's pixels are the same size on a screen, and chunky, because fine dots read as noise).** One cell pitch (dot plus gap) per platform, a token in `TideGlyph.pitch` (SqueakIcons): **Mac 3pt** (2.25pt dot, 0.75pt gap), **iPhone 3.5pt** (2.625pt dot, 0.875pt gap); the gap is a quarter of the pitch, and drawn dot edges snap to whole device pixels (a crisp square at 2x and 3x). A glyph's size is `cols × pitch` by `rows × pitch` less the trailing gap; a call site picks a grid (columns × rows) that fits its slot and never scales one: micro 4×2, mini 6×3 (buttons, busy rows, slots), medium 7×3 (phone buttons), compact 7×4 (a Mac mark beside a title, 20pt), mark 10×4 (a row's working mark), stream 16×5 (the Mac working line), large 14×5, `Grid.fitting(width:rows:)` for a slot of a given width. **Motion (owner, 2026-11-16: the stream read as a pipe; it must look random, glyph-like, fading outward):** each cell's brightness is smooth noise over (x, y, time) with a 1-2 cell correlation length, carried along a slow drift in a seeded, slowly turning direction (no favoured direction), with occasional brighter sparkle cells. A radial fade from the centre multiplies every cell toward all four edges (corners darkest), continuous so edge cells carry partial alpha, on every grid from micro to stream. Brightness is quantised to off, 30%, 60%, 100% with soft steps, so a cell changes over about 0.3-0.8 s; about 40% of cells are off at any moment (35-45% tested), no row or column is lit end to end, and spatial autocorrelation is the same along x and y. **Motion bound:** the motion's rate stays within 0.7×–1.1× of nominal; the shared clock advances at most 0.1 s per frame and never backwards, so a stall, sleep or a busy frame resumes where the motion was and never surges. A glyph fits its slot by its grid, so a slot never changes size when the state does. Each instance has its own seed and the motion never repeats; 30 fps cap; paused only while the app is in the background. **The glyph rule (owner, 2026-11-17): the glyph means activity, so it appears only animated and only on something that is working right now; never a frozen or static glyph, never grey.** Idle, finished, read, closed, archived, stale or quiet-but-not-working, and offline (the phone while the Mac is not answering) show **no glyph at all**; the row keeps its other marks (triangle for waiting, circle-x for failed, semibold for unread). Under Reduce Motion a working row shows `loader-circle` in `working` instead, so state still reads. A folded pond or stream row shows the glyph only if at least one duck under it is working right now (background tasks count). One decision for every surface: `GlyphPresentation.of(working:reduceMotion:)` (SqueakIcons) → `animatedGlyph`, `reduceMotionIcon` or `none`. Only working views build the timeline. **The only motion in lists is work in progress.** A chat waiting only on background tasks shows the same glyph at 70%. **Every other state is `StatusMark`, still, never a count:** the `triangle-alert` glyph in `warning` (waiting, any reason; the number lives in the tooltip and VoiceOver label), `circle-x` in `negative` (failed), nothing for unread (the title is semibold `ink` instead), nothing (idle; a folded row's grey item count is a count, not a state). Each chat tab leads with its thread duck (§6.5, 16pt, the agent as its badge) before the title. Sidebar rows are dense (owner's decision, 2026-11-09): project header 28pt (10pt chevron in a 12pt column, 18pt artwork, 13pt semibold title, worktree count in `subtle` tabular `meta` in the slot), worktree and chat rows 28pt (38pt with a branch line), 16pt indent per level, 8pt side padding, `selected` at 75% and hover at 40%. Never two marks in a slot, and a state change cross-fades in the same slot. Every mark has a tooltip and a VoiceOver label:

| Mark                                                        | Meaning                     | Tooltip / VoiceOver (exact)                                |
| ----------------------------------------------------------- | --------------------------- | ---------------------------------------------------------- |
| `TideGlyph` (`loader-circle` under Reduce Motion)                    | a turn is running           | "Working"                                                  |
| the same glyph, quiet variant                               | only background tasks run   | "Waiting for background tasks"                             |
| triangle-alert (`StatusMark`)                               | an approval or a plan waits | "Waiting for your approval" / "Plan ready for your review" |
| triangle-alert (`StatusMark`)                               | a question waits on you     | "Waiting for your answer"                                  |
| red `circle-x` (`StatusMark`)                               | the turn failed             | "Failed"                                                   |
| none: the title is semibold until opened                    | finished, not opened since  | "Finished, not opened yet"                                 |
| none (the age shows)                                        | finished and read, or idle  | VoiceOver reads "last active 12 minutes ago"               |
| folded project or workspace shows the highest-priority mark | same words, plus the count  | "Waiting for your approval, 2 chats"                       |

The words a person can still read are: Waiting for your approval, Waiting for your answer, Plan ready for your review, Working, Finished, not opened yet, Failed, and Offline (duck, footer, banner only). Search and notifications also use **Waiting**, **Unread**, **Working**, **Failed**. Old synonyms keep parsing in the search line (`needs you`, `blocked`, `question`, `done`, `finished`, `error`, `idle`) so nobody's habit breaks; they are not offered. "Idle", "done" and "needs you" are retired as shown words.

### 8.2 Session row

The atom of every list: the menu-bar panel, the workbench sidebar, the phone's home.

```
Payment retry logic              C   ●      ← title, one line; Conductor marker; mark or age
```

- **Leading icon:** the thread duck (§6.5) in the thread's colour, the agent as its corner badge, then the title.
- The headline is the chat's own title; a chat with no title falls back to `repo · branch`. No state word, no agent, no repo on a Mac sidebar row (the tree already says the pond and stream).
- A row waiting on you, or finished and unread, has its title in `ink` semibold; every other title is regular `muted`; the selected row is `ink`.
- Mac rows are one line, 28pt; the chat's step lives in the live row inside the chat. The menu-bar panel's rows keep `repo · agent` and one line of the agent's words, with the same marks. **Phone** rows have one more line in muted footnote type: the ask for a chat waiting on you (the tool heading or the question), the failure reason for a failed one, and otherwise the agent's last words, one line. No state word, no agent name.
- **Conductor marker:** a chat Conductor holds carries a plain SF Symbol, `point.3.connected.trianglepath.dotted`, 14pt in the muted colour, after the title, tooltip and accessibility label "Conductor chat" (never Conductor's own icon). Native chats carry none.
- **Every list is newest first by last activity** (a chat never moves because of its state; the one exception is the Pond Dashboard's Ducks list, which puts working Ducks first, section 8.12). Folded rows (project, stream) show the highest-priority mark inside instead of their age; expanded ones show their age. Ties are stable by title. The menu-bar panel is one such list, with no strip or section for what waits: a chat waiting on you opens as its answer card in its place. The Telegram radar keeps its section headings (Needs you, Working, Done, Error, Idle) with their glyphs; Telegram has no tooltip, so words are its only second signal.
- A row is a button: it opens the session's detail (app) or offers its actions (phone). Hover: `surface-raised`.
- **Search** (the dock): chips **Waiting**, **Unread**, **Working**, **Failed**, **Claude**, **Codex** and up to five projects; the line is read as filters (the four state words, `claude`, `codex`, `today`, `yesterday`, `this week`, `project:` / `in:`) and free words; legacy synonyms are accepted but not offered. **Waiting** opens the decision cards page, titled "Waiting for you", whose cards carry no state header either (§8.10).
- The chat header on the phone is title, then `pond · stream · +142 −38` in `muted`; no state word and no age. The live step shows above the composer, as on the Mac.
- **Motion means working**: `TideGlyph` is the only thing in a list that moves.

- **Stream and pond marks (owner, 2026-11-16; replace the stream glyph, the dot-grid loader and the matrix glyph everywhere, Mac and iPhone).** A stream, a pond row and a pond
  page card show the rollup as one mark in a fixed slot (20-24pt Mac, 24-34pt iPhone): working `TideGlyph` in `working`, needs you the `triangle-alert` glyph, error `circle-x`
  in `negative`, unread and idle **nothing** (the slot stays empty; no still glyph: the glyph only ever moves, on work; unread is the title's weight). No count on any mark: a pond row's needs-you number is in its tooltip and VoiceOver label. **One rollup decides every mark:**
  the daemon gives each pond and each stream `activity` (`working`, `needs_you`, `error`, `idle`; needs you beats working beats error beats idle; a chat held by a running
  duckling counts as working) with `working` and `needsYou` counts (phone view `ponds[]` and `streams[]`; `/state.pondStatus`); the surfaces draw it and decide nothing.

- **One rule for Needs you (owner, 2026-11-26).** A chat needs the person when it waits on an approval or an answer, repeats a failing step, or **failed and the person has not seen it**; the daemon decides (`src/fleet/needs-you.ts`; the host sends `needsYou` on each chat and Duck, and `counts.needsYou` counts every Duck by it, open or not) and the Mac's `NeedsYou` mirrors it. The sidebar mark, the Pond Dashboard's tile and list, the board's Needs you lane, the Duck badge and the rollup count all read it. The mark keeps its shape (triangle for waiting, `circle-x` for a pond whose only need is failures). A failure **stops counting** when the person opens the chat (looking at it reads it, like a finished turn), when they choose **Dismiss** (a failed row's button on the Dashboard, "Dismiss failure" on its menu), when the chat is sent anything, or after 24 hours untouched; the failure's own row stays in the transcript. Every pond mark is a control: its tooltip names the chats ("1 chat failed: Zoom SDK Video Subscription Instability"), and a click opens the one chat, or the pond's Needs you list when several. A Duck's failed badge (`circle-x`, `negative`) opens its chat and its tooltip carries the failure's words.

- **Project chat list and working glyph** (owner-approved, 2026-11-09):
  This direction supersedes the earlier glyph corrections below. The phone's
  project page uses a flat list with a project icon, large name, actual thread/stream
  counts and project-scoped search. Each compact row retains its agent icon, title,
  preview/action and timestamp. Running activity sits at the trailing end of the
  secondary line, below the age; it never replaces agent identity or paints over text.
  Unread is title weight, with no separate attention section or status dots. Activity
  uses abstract square pixels in one shared Canvas renderer on iOS and macOS. Every
  glyph, small or large, has a vignette opacity fade to transparent on every edge;
  there is no visible inactive-cell lattice, enclosing tile or hard clipping boundary.
  Pixels remain crisp, and Reduce Motion shows the `loader-circle` icon instead. The phone's compact
  activity is monochrome (pure white in dark mode, pure black in light mode),
  independent of state colours. The trailing glyph is 104×26pt before Dynamic Type
  scaling (capped at 120×38pt), adding rows and columns rather than stretching pixels.
  Each project/chat identity seeds its own pixel pattern, speed, phase offset and
  4.2–6s rhythm, so stacked rows never share a global beat. Within one row, the
  heading, preview and matrix share that rhythm: a brighter white/black light
  crosses the letters, then blooms in the trailing pixels. A 4pt halo makes the
  text sweep visible; the base text remains at 84% opacity. It stops moving
  under Reduce Motion or when the Mac is unavailable.
  The main projects page uses the same trailing glyph and title lighting. Running
  projects and projects with unopened finished chats lead read, quiet projects;
  each group stays newest first and updates live. Finished chats remain bold until
  the chat is opened, including chats never opened on this phone. Opening only
  the project does not clear unread state. Projects slide into their new positions
  with a gentle spring (0.45s response, 0.9 damping); new rows also fade in with an
  8pt offset. Reduce Motion disables reordering movement.
  Mac stream thread tabs use a separate 64×20pt monochrome matrix beside the
  title and provider marker while running, with the same vignette fade. The tab's
  activity never covers the title or replaces the provider identity.
  Stream thread tabs never follow activity sorting: existing positions persist
  through refreshes, stream switches and app relaunches. New chats append on the
  right, closed chats leave the strip, and dragging a chat onto another moves it
  before that tab. This ordering is independent of the live main projects inbox.
  Project-row vertical padding is 10pt; project chat rows use 8pt, keeping the
  richer activity treatment in a slightly more compact preview.

- **The phone's Home is the projects list** (owner's decision, 2026-11-08, after
  Happy; it began 2026-10-21 as group cards). The standalone app has no tab bar:
  one screen, the large title **Sessions**, the duck top left (§6.3) and, top
  right, one glass capsule holding **Usage** and **Settings** (Settings opens as
  a sheet; before iOS 26 the same two icons, flat). A host that embeds
  `SqueakRootView` keeps group cards and, with no bar of its own, a segmented switch to pick **Projects** (one card per
  repository) or **Status** (one card per mark that has chats in it, in
  priority order: Waiting for you, Failed, Unread, Working), over the same
  snapshot, so nothing waits on the network. A card is one neutral surface
  (12pt, a hairline, no shadow, no state fill) and stays short:
  - A **project row** (owner's decision, 2026-11-08): Projects is one flat
    list, no cards, one row per repository. A 52pt round project icon; the
    name and the newest chat's age; the newest chat's title in `muted`; the
    count in `subtle` ("3 chats", the active ones; it no longer counts states). The trailing slot is the project's mark by priority, else the age.
  - **The corner says what is new** (owner's decision, 2026-11-08, after Happy):
    the top-right corner of a project row and of a chat row is the time, or a
    mark in its place: the amber triangle or grey question bubble when the agent
    waits on you, a semibold title when it answered and you have not looked. There is no "New replies"
    section; an unread chat stays on its project's row (even once it is older
    than the active window) until you open it. The mark's words are its tooltip,
    and VoiceOver hears them. Hairlines start at the text. The
    row opens the project, and a chat is opened from the project's own page;
    Home never opens a chat from this list.
  - A **status card**: the mark's heading, its mark (not under Waiting for you, which has
    its left edge and badge) and a count, then its first chats. A group of six
    or fewer opens **in place** (the header and **Show all N / Show less** are
    disclosure buttons, the chevron turns, VoiceOver hears expanded or
    collapsed), so a tap never lands on a nearly empty page. A longer group, and
    Waiting for you, whose one-tap answers are the reason to go there, open their own
    list under a compact bar.
  - A chat row: the agent's own app icon (Claude, Codex; a neutral tile for any
    other) with a Conductor badge when Conductor holds it, title and, in the trailing slot, the age or its mark
    (VoiceOver: "last active 12 minutes ago"), and one muted line: the ask for a chat waiting on you, the
    failure reason for a failed one, otherwise the agent's last words. No state word, no agent name.
    An approval that only the Mac can give says so; no button promises it. Each row is its own tap target.
  - One duck, in the header; never in a card. **Earlier** is a quiet card at the
    foot. Swipe actions live in the lists, not on Home.
  - **The dock** (owner's decision, 2026-11-08): at the foot, one 56pt glass
    capsule search field, "Search projects and chats…", with a 44pt round
    **New chat** beside it (only when the Mac can list workspaces). 16pt from
    each side, 8pt above the safe area, riding above the keyboard. A scrim from
    the screen's foot to the capsule's middle fades into the list so nothing
    reads through it, and the list scrolls clear of it. Typing replaces the list
    with every match, active chats then Earlier, each newest first. Focused and
    empty, a row of chips sits over the dock: **Waiting** (with its count; it
    opens the decision cards page, titled "Waiting for you"), **Unread**, **Working**, **Failed**,
    **Claude**, **Codex** and up to five projects, the newest first. A tapped
    chip becomes a removable token in that row (VoiceOver: "Working filter,
    removes this filter"), not text. The line is read as filters and words:
    the four state words (waiting, unread, working, failed) and their old synonyms (needs you, blocked, question; running; done, finished; error; idle), `claude` or `codex`,
    `today`, `yesterday`, `this week` by last activity, `project:name` or
    `in:name` by prefix, and any other word, which must appear in the title,
    project, branch, repo, the agent's last words or its question. Words are
    all required, kinds of filter are all required, two states or two agents
    are either. Case and accents do not matter. A chat opened from a link or
    notification still opens straight away. The dock hides on every pushed page.
- **Each project wears Conductor's own icon** (2026-10-23). The Mac reads the
  icon Conductor shows for each repository (`repos.icon`), shrinks it to 96 px
  and sends it with the recent chats; the phone puts it on the project's card
  and before a chat's title wherever the project is not already the heading.
  A project with none keeps the neutral folder tile on its card and nothing on
  a row: the phone never invents a mark. The icons are the person's own, so a
  duck among them is theirs; the mascot rule is about the app's own artwork.
- **Motion means working.** A chat that is working has `TideGlyph` (mark grid) in its trailing slot: Reduce Motion shows `loader-circle`, and
  a Mac that has stopped answering shows no glyph, because then "working"
  is only the last thing it said. Nothing else on Home moves.
- **A chat can be renamed** from its header, or by pressing and holding its row
  (Rename). It is a signed command: the Mac sets the chat's title in Conductor's
  own database, so it is renamed there too, and the new name shows with the
  Mac's next view. Only a chat Conductor holds open can be renamed.
- **On the Mac a thread is renamed in place, never in an alert:** Rename… (context menu) or a double-click on a sidebar row turns the title into a borderless field in its own font and place (all selected, `bg` fill, `line-strong` outline). Return saves and shows the new name at once; an empty or over-long name keeps the field open with one small `negative` line floating under it; Esc or a click elsewhere cancels. Squeak's own chats only; one thread edits at a time.
- **Between two messages, the work is counted**: "Worked · 5 steps" stands
  where the agent worked, from the number of tool calls the Mac counts between
  messages. Never what they were: a command never leaves the Mac this way.
- **Earlier is a page with controls** (2026-10-23). The chats that went quiet,
  newest first, each tagged **Open** or **Closed** (whether its tab is open in
  Conductor; the Mac says so per chat, and an older Mac sends nothing, so the
  tags and the switch are simply absent). A segmented switch picks **All** or
  **Open in Conductor** (each with its count); chips narrow by **Project**,
  **Agent** and **Outcome** (done, error, idle) and order by **Newest first** or
  **By project** (sections). A line says how many of the loaded chats show
  ("3 of 6 chats") with **Clear filters**; searching works beside them, and
  **Show more** loads older chats from the Mac, which the filters then apply to.
  Every chat whose tab is open is always on the list, however quiet. A chat
  closed in Conductor can be read but not answered from the phone: a reply
  would run in the background where Conductor shows nothing.
- **New chat sheet: replaced (2026-11-11).** The sheet of cards is gone; starting work is three pages (§ "Create: New pond, New stream, New thread"): the sidebar's Create opens New pond, a pond's "+" opens New stream, a stream's "+" opens New thread. The model, thinking and first-message choices live on New thread.
  **Agent** (Claude or Codex, as their own icons), **Model** (Conductor's own model picker, as the Mac
  lists it: its favourites first, "More models" for the rest), **Thinking** (the levels the chosen
  model takes, from Low up to Max; a model with none, like Haiku 4.5, shows no row) and **First message**.
  A line over Start chat says what will start ("Opus 5.5 · 1M · medium thinking · storefront"), so
  the choice is on screen before it is made. The Mac checks the model and level against Conductor's
  list again, and starts the chat through Conductor's own `sessions/register` so the chat is created
  with them. An older Mac sends no list, and the sheet then offers no model or thinking choice.
- **A photo can go with a message** (2026-10-23), in a chat's composer and in New chat's first message:
  a paperclip opens the system photo picker (up to four, nothing asked of the person), small pictures
  wait in a tray with an x on each, and Send uploads them first ("Sending photo 1 of 2…") and then the
  message. Conductor's relay refuses attachments, so the phone does what Conductor does itself: the Mac
  saves each photo (shrunk to 1600 px on the phone, JPEG or PNG only, checked by its bytes) under the
  chat's or workspace's own `.context/attachments/<id>/` and the message names the path on a
  `[Image: …]` line the agent reads. In the chat those lines are a "Photo" or "2 photos" pill, never
  text. Where a photo is written is the Mac's own record of the folder, never anything the phone says.
- **A chat screen has no dock.** Its composer sits at the bottom. It opens at the newest message and follows what arrives only while
  you are at the bottom; read further up and it lets go, with a "New" pill to come back.
  And it never goes blank while the Mac moves a chat
  between the active and recent lists (the two reach the phone separately): the
  phone keeps its last view of the chat for 90 s.

### 8.3 Badge

Red pill with a white count for things that need you; yellow (ink count) for unreviewed
finishes; otherwise absent. 20px tall, `radius-round`, 11pt bold, tabular.

### 8.4 Decision card

For an agent that ended its turn on a lettered choice — the flagship
interaction on the phone and in Telegram.

```
┌─────────────────────────────────────────┐
│ ● farm-dashboard · light-control        │  heading + state dot
│   needs a decision                      │  meta
│                                         │
│ Arm device control on the farm?         │  the question, heading
│                                         │
│ ┌───┐ Arm it now            recommended │  option: letter chip + title
│ │ A │                                   │
│ └───┘                                   │
│ ┌───┐ Arm it later, near the hardware   │
│ │ B │                                   │
│ └───┘                                   │
│ ┌───┐ Leave it off                      │
│ │ C │                                   │
│ └───┘                                   │
│                                         │
│ Read full message   ·   Reply…          │  secondary actions
└─────────────────────────────────────────┘
```

- Options are full-width tappable rows (≥ 44pt tall on mobile), letter in a
  `radius-chip` square, title in `label`.
- The recommended option is marked with the word **recommended** in `muted`
  (Telegram: `★` on the letter button). It is _not_ pre-selected or coloured —
  the choice stays the user's.
- On the phone's Waiting for you page the card carries no edge or dot (the tab
  already says it): the header reads `project · branch · age`, and the status
  line (sending, `Sent · <what>`, or the failure, the only red) sits directly
  under it; a sent card collapses to header plus that line.
- After a tap the card collapses to a receipt: `✓ Sent B in Conductor` (or
  `in the background`, with the reason). A receipt is not tappable again.
- Options that could cause irreversible effects are not special-cased
  visually; the agent's own wording carries that. Squeak never adds urgency.

### 8.5 Reply composer

A single text field with the target named in its placeholder: _"Message for
orchard · irrigation"_. Send is the only primary button. The composer stays;
each sent message carries its delivery state. The three plain states are a
glyph beside the time, never words: a clock while it goes, one check once the
Mac has it, two checks (in `ink`) once the agent has it — its turn started
from it, the turn shows the steer, or it left Conductor's queue. VoiceOver
still reads the words (_Sent_, _Read by Claude_). Everything else keeps one
short muted line: _Queued_ (and the message text drawn in `muted` until the
agent reads it, as a mid-turn message waits), _Steered at 14:05_, and any
problem as a full sentence (_Not sent. …_, _Couldn't confirm it arrived. …_). If the
turn then ends with no answer after it (an error, a stop), the line becomes
**Turn ended**, the final state. A steer's line carries its time: _Steered at
14:05 · Read by Claude_. "Sent" only ever means the Mac has it. A sent bubble
never takes more than about 85% of the width.

An answer from before the one being worked on keeps full-contrast text (it is
never faded to say "old"): a small muted **Previous answer** caption sits above
it and a hairline (`line`) closes it before what follows. At the larger text
sizes (from XXL) the stack under the chat (notices, queue, background work,
setup line, composer) is capped at 40% of the screen and scrolls, and each
queued message's Steer now and ⋯ sit under its text. It never sends to a session the user did not explicitly pick.

While the agent works and nothing is typed, the button is **Stop** (a
`negative` square on `surface-raised`, Conductor's own Stop; the working
row says "Stopping…" until it has). Once you type, it is Send again.

While the agent works, Send becomes **Queue** and is still the only control:
a tap queues, and holding it (on the Mac, its chevron or ⇧⌘↩) offers
**Steer now**. No picker or second button: steering is the rarer, deliberate
act, so it is never sticky and every message starts queued. The explanation
is one line, shown until the first message sent mid-turn.

**Queued messages are not in the chat** (owner's decision, 2026-10-19,
after Cursor's and Codex's queues). They stack as cards above the composer,
oldest first, under one muted line ("Queued · Claude reads them after this
turn"): the text in two lines, **Steer now** (secondary), and a ⋯ menu with
Edit and Delete. Edit takes the text back into the field. A card moves into
the chat as your message only when the agent picks it up. The cards are
Conductor's own queue, so one typed on the Mac shows too; a card the Mac has
not listed yet says "Queuing…" and has no actions.

**A steer lands inside the turn.** The steps before it fold to one quiet line
("Worked · 6 steps", a tap opens them), your message sits under it with
"Steered into the current turn", and the turn carries on below it ("Reading
your message…" until the agent's next step). A finished turn's steps fold the
same way above its answer.

A working chat has no Activity tab: the "Claude · Running tests…" row is
folded by default, with a small live box under it (`surface-raised`,
`radius-card`, `line` border) showing the newest three steps one line each,
the newest in `ink`; it follows the turn without moving the chat. A tap
opens every step, one line each, a tap on a step opens its whole text.
"Show thinking live" (on by default) streams the whole turn of the chat
on screen.

The session header is two lines (in the iPhone's navigation bar): the title,
then state, age and as much of repo, agent and diff as fits. The transcript
gets the room.

An image the agent put in its answer (`![alt](path)` on its own line) is a
`surface-raised` card with its description and "Image · tap to show": the
file is on the Mac, and nothing leaves it until you tap. Loaded, it shows
inline (at most 360pt tall, `radius-card`, `line` border); a tap opens it
full screen on black, pinch to zoom, with Share.

### 8.6 Push card (Telegram and mobile notifications)

Three short lines at most, as specified in `CLAUDE.md`:

1. `🔴 repo · branch — waiting for your approval` (glyph, name, what it waits on)
2. What the agent said, markdown stripped, cut at a sentence boundary.
3. Only on a finish: what changed on disk, in italics, no commit counts.

Buttons are per-session actions only (letters, Reply, Full message, View
Diff). Nothing on a card duplicates a command.

### 8.7 Empty, offline and error states

| State               | Duck      | Copy                                                                       |
| ------------------- | --------- | -------------------------------------------------------------------------- |
| Nothing running     | `asleep`  | "Nothing's running. The duck is resting."                                  |
| Everything idle     | `idle`    | "All quiet. 4 sessions open, none working."                                |
| Squeak unreachable  | `offline` | "Can't reach Squeak on this Mac. Is it running?" + **Start Squeak** button |
| Mobile, Mac offline | `offline` | "Your Mac is offline. You'll see updates when it's back."                  |

An empty state always says what is true and, if there is one, the single
action that changes it. No "Oops".

### 8.8 Diff viewer

Mono `code` style. Added lines on a 12% tint of working-green, removed on a
12% tint of `negative` (with the Stop button and a destructive Deny, the only red besides failure), deliberately tinted, never saturated. File list first, one file's
patch second (as Telegram does today). Paths truncate from the start.

### 8.9 Buttons

| Kind        | Dark                                             | Light                                 | Use                                |
| ----------- | ------------------------------------------------ | ------------------------------------- | ---------------------------------- |
| Primary     | `duck` fill, `#18181B` text                      | `#18181B` fill, white text            | One per screen: Send, Start Squeak |
| Secondary   | `surface-raised` fill, `ink` text, `line` border | white fill, `ink` text, `line` border | Everything else                    |
| Quiet       | text only, `muted`                               | text only, `muted`                    | Tertiary: Read full message        |
| Destructive | `surface-raised` fill, `negative` text           | white fill, red text                  | Stop an agent, disconnect a device |

The duck-yellow primary is the brand's single loud control. On light
backgrounds the primary is ink-black instead, because yellow fails on white
(§3.4).

### 8.10 Workbench

- **A duckling is a tab in the centre strip** (owner 2026-11-16; `DockDucklings`, `CentreStripOrder`): the bar's chips, the Thread panel's Running list, an Agent step row and the dashboard's chips open it right after its parent thread's tab, titled with its task name; its body is the duckling's steps and "What it was asked" at the transcript's reading column. Opening an open one selects it; closing the open one returns to the parent thread; the tab shows the working glyph in its slot while it runs. It can be dragged to the right or bottom strip. Session state, never saved; dropped when its thread's tab closes. Any strip's tabs shrink to their floor and then scroll inside the strip, never past its edge.
- **Tab width and look (`ChatTabWidth`, `StripTab`; one component for the centre, right and bottom strips, owner 2026-11-16):** a tab hugs its content and is never padded to a width: 7pt side padding, 16pt icon, 6pt gap, title in `body` (13pt; `ink` selected, `muted` otherwise), 4pt gap, a 14pt trailing slot that is always reserved (tabs never shift): it holds the × while the pointer is on that tab (selected or not) and otherwise the tab's activity, 2pt accent underline when selected. Tabs sit edge to edge (the padding is the gap). A title is at most 200pt, tail-truncated, and truncates only when the strip genuinely runs out of room: then the longest tabs give way first to a shared cap (`ChatTabWidth.cap`, shorter tabs keep their own width) down to a 98pt floor (chrome plus 44pt of title), then the strip scrolls. The agent icon stays steady (no pulse). **Activity lives in the slot** (`TabSlotContent`): working (a chat turn, its ducklings or background work, a duckling tab, a terminal whose shell has a foreground process other than itself, polled once a second) shows the moving `TideGlyph` micro 4×2 in `working`; needs you shows the `StatusMark` triangle in `warning`; idle and read show nothing. Hover crossfades the × over either (quick) and un-hover brings it back; Reduce Motion shows the `loader-circle` icon. The full working indicator stays in the chat's working row.

The conversation window of Squeak for Mac. Mocks and renders: `.context/design/` (1440×900). Anything not covered by another section is defined here.

#### What it is

The conversation window becomes a **workbench**: where you work with agents, not only read them. Squeak's native chats and Conductor's chats live in one window.
Structure follows Conductor (sidebar → workspace sheet → inspector); transcript craft follows Happy (centred column, quiet tool previews, cards that stop you); colour, type, voice and the duck are Squeak's (§3–§6, §9). The principle is unchanged: **the duck carries the emotion, the interface carries the facts.**

#### Pane toggles

Each side pane owns its toggle (`PaneToggle` in SqueakMacCore). Open, the sidebar's toggle sits at the trailing edge of its 44pt top bar; Back and Forward form a pair just after the traffic lights. The inspector's toggle stays at its leading edge. Closed, the sidebar toggle sits after the traffic lights in the centre header and the inspector toggle at the far right. The left toggle follows the remembered sidebar width; the right follows the inspector edge. Both stay vertically centred in the same 44pt bar, with 28pt hit targets. One overlay draws them, using the same panel-left / panel-right glyphs, hover fill, tooltips, accessible labels and existing shortcuts. No shortcut is added.

#### Layout (design reference 1440×900; minimum 960×620)

```
┌ Sidebar 256 ┬ Centre (flex) ────────────────────────────┬ Inspector 320 ┐
│ lights/44   │ toolbar 44: crumb · branch · +/− · toggle │ tabs 44        │
│ New chat    │ chat tabs 36                              │ Changes        │
│ Search ⌘K   │ transcript, column ≤ 880 (bottom-anchored)│ Files          │
│ Tree        │ live row, background, queue, composer     │ Review …       │
│             │                                           │                │
│ footer 56   │                                           │                │
└─────────────┴───────────────────────────────────────────┴────────────────┘
```

- Panes are resizable: sidebar 200–360 (default 248), inspector 280–520 (default 320) (every split divider, sidebar, inspector and terminal alike, is one 1pt `line` hairline (`Tokens.Divider.thickness`) in a `Tokens.Divider.hit` (8pt) invisible hit area, no visible grip: the hairline goes `line-strong`, never thicker, under the pointer or a drag, the cursor says resize, a double click restores the default; the width follows the drag from where it started, so nothing jumps). A wide pane yields so the centre keeps 420. Sidebar ⌘B, inspector ⌘⌥B; both collapse to zero. Widths are remembered across launches. **The inspector is closed by default**, so the column is the full 880 on a 1440 window; it opens on demand and stays as the person left it.
- **Reading column (stream thread, owner 2026-11-09):** the transcript (messages, Thinking and tool rows, turn footers, the running line), the background strip and the composer share one centred column of at most **780pt** (the Room's feed, cards and composer use the same width) with a side inset of at least **32pt** (`Tokens.Workbench.contentWidth`/`readingInsetMin`): column = `min(780, available − 64)`, and a window wider than 844 grows the inset instead. The composer's edges are the transcript's. (Supersedes the 880/16 column below for the chat; diffs and terminal output are unchanged.)
- **Column:** `min(880, available − 32)`. With the inspector closed at 1440 it is 880; with both panes open it is ~840 and reaches 880 at ~1544. Transcript, background strip, queue and composer share one column. Diffs and terminal output fill the column's width, never wider.
- Grounds (Mac dark neutrals, §3.2): centre = `bg`; sidebar and inspector = `sidebar`; cards, composer, user bubbles = `surface`; popovers, sheets, approval cards = `surface-raised`; selected row/tab = `selected`. Light: centre `bg` (#FFFFFF), sidebar/inspector `sidebar` (#FAFAF9), cards `surface-raised` (white). Separation is **`line` hairlines**, never shadow inside the window (§5). Only the sheet and ⌘K palette float and use `shadow-float`.
- The transcript is **bottom-anchored** when longer than the viewport (newest at the composer, a 28pt fade at the top) and top-anchored when short.
- Window chrome (owner 2026-11-19): macOS's standard title bar, an opaque strip holding only the system traffic lights, with the content starting below it; in full screen macOS slides it down with the menu bar. Squeak never touches the title bar's own views or the full-screen reveal window, and draws no custom window controls: the custom chrome made full screen stutter. The tab strip's bottom hairline is the only line under the sidebar's top row.

- **In-app menus (owner, 2026-11-11):** dropdowns and secondary-click menus use `SqueakMenu`, `SqueakPicker`, and `.squeakContextMenu`, sharing Squeak's surface, 13pt text, neutral hover/keyboard selection, 32pt minimum rows, disabled states, checkmarks and shortcut hints. Nested actions close their whole menu chain. Escape and outside clicks dismiss; arrows and Return navigate and choose. These menus also belong to the floating quick-message and menu-bar panels for outside-click handling.
- **Creation form inputs (owner, 2026-11-11):** New pond and New stream use `NewPageTextFieldStyle`: at least 44pt tall, 12pt horizontal padding, room above and below the caret, and a visible focus border. Labels remain above the fields.
- **Next thread navigation (owner, 2026-11-11):** "Next request" opens a thread awaiting a reply; "Next update" opens unread completed work. The button sits in the composer's column, aligned with its right edge. Idle threads reserve a 40pt dock row for it; working threads share the running row. It never overlays transcript text. Button surface is opaque, 32pt high.

#### Regions

##### Sidebar

Owner correction (2026-11-09): improve the current UI, ignoring the generated redesign concepts. Navigation has **projects → worktrees only**. Chats appear exclusively as stream tabs after opening a stream; worktrees never expand. Projects may collapse, newest first as before. The sidebar's search filters project/worktree names without inserting chat results.

- **Top:** native traffic lights and collapse control, then the duck and Squeak wordmark, **Home** (⇧⌘H) and **Create** (New pond; ⇧⌘N is New stream), Search projects, and Open project. **Job:** the two things you do from nowhere, go back to the overview and start work, sit above everything, one 28pt row each with its key quietly at the end. New stream makes one in the only project at once, or asks which in a menu when there are several. Open project chooses a git repository through the native folder picker and registers it with the existing host; failures are shown plainly. Creating chats stays in the stream's tab strip.
- **Projects:** Conductor's actual repository artwork (`repos.icon`, read-only), 24pt; a neutral letter tile when no supported artwork exists. Names are system 15pt semibold, 38pt rows. The project-row + creates a worktree using the existing flow; project settings remain in its context menu.
- **Streams:** a 15pt branch glyph, system 14pt name, optional 11pt git branch on its own line (a stream always shows its branch beside it). Rows are 34pt, or 44pt with a branch line. Selection uses the existing neutral selected surface. Clicking opens its chat (keeps the current chat if it already belongs to that stream, otherwise newest); an empty native stream opens the New chat form scoped to it. Setup/run/archive context menus remain available.
- **Main (git ponds):** **Job:** work in the pond's own folder without making a stream. The first row under every git pond, ahead of pins and streams, reads "Main · <branch the folder is on>" (a detached head is its short sha), `subtle` branch glyph like a stream, always there with or without threads; its "+" starts a thread in Main. Its chats have `cwd` = the pond's root and no stream (the model of a plain-folder pond's chats), so they group under Main, never under "Other sessions". Changes are the uncommitted changes in the root; Create PR appears only on a branch other than the default (on the default branch the primary is Commit & push when something is uncommitted); there is no target branch, no merge target and no Archive for Main, and its context menu has only "New thread in Main" and read/unread. The pond's page lists the same Main card first.
- **Pins, read and diff stat:** **Job:** keep the few streams you live in on top and see which have work on disk without opening them. A pinned stream sits first in its project (a `pin` glyph, `subtle`); otherwise rows stay newest first, and pinning is the person's choice, never a state. A stream row shows `+n −n` (`success` green, `negative` red, tabular 11pt) once its diff has been read, which is when its chat has been opened; rows nobody looked at are not polled. **P** pins and **R** marks read or unread on a focused row (click it to focus), also in its context menu; "unread" puts back the semibold title of a finished turn. Squeak's own marks stay: no coloured status per stream.
- **Activity in navigation:** no colored state dots or waiting badges. Running uses the small glyph field; finished unread uses semibold text. Setup failure retains its actionable failure glyph. Existing approval/question handling stays inside the conversation, with its existing semantics.
- **Footer:** connection control (This Mac while connected), Usage and Settings. Brand is no longer duplicated here.

##### Dashboard (⇧⌘H)

The single overview replaces the separate Home row. The sidebar offers Dashboard, Create and Search.
Dashboard combines resuming work with a kanban board of observed streams across projects:
**Needs you**, **In progress**, **Done**, **Idle**. Waiting or recently failed chats place a stream in
Needs you; otherwise running work takes precedence over finished work, then idle. A card opens the chat
responsible for its column. Dead agents are not shown as running or waiting. Columns are driven by actual
agent state; there is no manual state-changing drag operation.

The header's **Continue last stream** returns to the last visited chat, or the newest available one.
A local filter searches pond, stream, branch and thread title. All observed streams are included;
the old fourteen-item cutoff is gone. Pins come first within a column, then newest activity. Cards show
project, chat title, available agent preview, branch, chat count and the shared status mark. Every column
has its own vertical scroll and empty state. At narrow window sizes the board scrolls horizontally,
keeping cards at least 220pt wide and headings readable. Light and dark use the workbench tokens.

##### Toolbar and chat tabs

- Toolbar: `pond / stream`, branch chip (mono), then the stream's diffstat (`+142 −38 · 6 files`, tabular, `success` green and `negative` red as in §8.8), **Open in ▾** (quiet), inspector toggle.
- Running tabs carry a clipped, faint blurred field of moving monospaced glyphs behind the sharp title, with no spinner. Only running tabs instantiate the animation timeline (12 fps); Reduce Motion holds a static frame. Finished unread titles are semibold. No navigation state marks are added beside tab titles.
- Tabs = the stream's threads (⌘T new, ⌃Tab next). **Close and reopen:** **Job:** a stream with many threads should not be a wall of tabs, and a closed one should not be lost. A tab's context menu has **Close tab**, which only hides it from the strip (the chat is untouched and stays in Conductor or the host), and **⇧⌘T** brings the last closed one back, newest first. The last tab cannot be closed; a chat opened from the sidebar or a notification shows again. ⌘W stays the window's, as macOS means it. **Split view (⌘D) is not built:** two live chats need a chat model per pane, and the window holds one open chat's messages, activity and draft; see §13. 28pt tabs in a 36 strip, max 260 wide: title, Conductor marker, trailing slot. The active tab keeps its existing selection surface. No sidebar chat list duplicates these tabs. Selected tab = `selected`.

##### Transcript (reading size `reading`, 15/24; `body` 13/19 stays for lists)

| Element       | Spec                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| User message  | **Job:** show what you said, apart from what the agent said, without avatars. Right-aligned `surface` bubble, `line` border, radius 16 with the corner on your side (bottom trailing) tightened to 6 so it points at the speaker, max 80% of the column, `reading` 15/24 in `ink` (sized by the centered row's proposed width, never the ScrollView viewport); under it `meta` right: time and delivery ("14:02 · Read by Claude", §8.5). 16, not `radius-card` 12: a bubble is a speech shape, a card is a container, and the two should not look alike. |
| Agent text    | no bubble, `ink`, 15/24, markdown; inline code = `selected` chip, mono 12.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Thinking      | **Job:** let you see the model's reasoning without it competing with the answer. One muted row: chevron, brain icon, "Thought for 8s" (the time says more than the bare word "Thinking"). Open: the summary in `muted`, upright 14/21 (italic is hard to read at length), behind a 1pt `line-strong` rule. Live: "Thinking…" open, following the newest summary. Default closed once finished.                                                                                                                                                            |
| Tool call     | **Job:** one glance says what the agent touched, and a click shows it. One 28pt row: Lucide icon 14, verb (`muted`, 56pt column so the targets line up), the target in mono inside a `selected` chip, the same chip as inline code (paths truncate from the **start**), right meta (`+18 −2`, `212 lines`, `6s`), chevron. A started subagent says "Agent". Click expands; hover recolours. Running: the loader before the time. Several steps between two messages fold to "Worked · 6 steps" (tap opens).                                               |
| Expanded Edit | file header (path, `+/−`) then the **inline diff**: mono `code`, 12/18, line numbers `subtle`, added on a 12% tint of `success`, removed on 12% of `negative` (§8.8), hunk header `subtle`. Never shows more than 14 lines before "Show all" (inspector holds the whole thing).                                                                                                                                                                                                                                                                           |
| Expanded Run  | `$ command` in `ink`, output tail in `muted`, ✓ in `working`; tail only while running.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Live row      | in the dock, not the transcript: `<loader> <step> · <elapsed>` ("Editing store.test.ts · 1m 12s", "Thinking · 40s", "Running tests · 6s", "Waiting on 2 ducklings · 2m"), 32pt, the elapsed time in mono `footnote`, right: `⌘.` to stop. Always reserved while a turn runs, above the background strip, so the transcript and composer can never clip it. The same string the phone shows; no model name, no "Claude is working".                                                                                                                        |
| Turn footer   | **Job:** how long it took and when, and Copy, without a banner. Under the last agent message of every finished turn (not the one still running): `footnote` `subtle` "1m 19s · 4:03 PM" (elapsed from your message to its last, then the time of day; either is left out when unknown), a Copy button (this message) and a ⋯ menu (Copy whole turn), both `muted` 14pt icons in 24pt targets. Always shown, quiet, 24pt reserved, so nothing jumps. Plain "1m 19s", not "1m, 19s": Squeak's elapsed words never take a comma (§9).                        |
| Turn end      | no banner; the live row goes away and the chat's mark in the sidebar becomes a semibold title (unless it is the open chat).                                                                                                                                                                                                                                                                                                                                                                                                                                 |

**Reading rhythm (owner-approved 2026-11-11, after Conductor; `Tokens.Workbench`, `MessageStyle.reading`).** Agent text is `reading` 14 pt with a line height of about 1.55 (`readingLeading` 4.9 pt extra leading), regular weight, in `ink` at 90% (near-white, never pure white); bold is semibold. The gap between paragraphs is 1.15 em (about 0.75 line, bigger than a line gap); a list has 1.0 em above and below, a heading 1.6 em above and 0.7 em below; list items sit 6 pt apart at every depth; lists are solid `•` bullets with a 1.65 em (about 23 pt) marker column and nesting step. Lettered option lines (`A) …`, A to H) are a list with a hanging indent, and "(recommended)" is glued to the word before it (no-break space) so it never wraps alone. Inline code is 90% of the text size on `selected` and adds no line height; a long path may break only after a `/` (zero-width space). Thinking text, when a thought is opened, is `subtle`; a thought with no summary has no row at all (only the live "Thinking…" line), and an opened thought is followed by the normal row gap. **Column:** the transcript's text is at most 740 pt, centred, 20 pt inside the composer's edges (`transcriptTextInset`, the composer keeps 780). **Dock fade:** a 48 pt gradient from `bg` to clear (`dockFadeHeight`) sits above the dock (the Next update button and the composer), non-interactive, and the transcript's bottom padding is at least the fade plus 8 pt so the last message is fully readable at the end.

**Presets in a chat's model menu (Claude chats).** The composer's model menu opens with a "Presets" section: the three shared presets (names from the synced presets), each with a `meta` `muted` line of its models ("Opus 5.5 · Sonnet codes · Haiku runs"), a check on the one the chat is on, and a quiet checked "Custom" row once it was edited by hand. A pick sets the model and thinking level at once and the code/run/plan-first split rides in front of the chat's next message (once). Codex chats keep the plain list.

##### Cards that need you

One anatomy, no state header: `surface-raised`, `radius-card`, `line` border, a 3pt left edge, `warning` for an approval or a plan and `subtle` for a question (no dot, no pulse; the edge is the only thing that marks "this one is waiting for you" in a long transcript); a failed chat has no card. First row: the card's own title (`heading`) and, at the right, the kind chip when there is one (the tool name in mono); then body, reason, action row. They arrive at `motion-emphasis`, in place at the end of the transcript, **without scrolling the user away** if they are reading up (a pill "Waiting for you ↓" appears instead).

| Card              | Title                                                                                        | Body                                                                                                                                                                                          | Actions                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Tool approval** | the plain-words sentence ("Run a command that deletes a folder"), the tool chip at the right | the command/path in a mono block, Claude's stated reason quoted                                                                                                                               | **Allow once** `↵` (the one `duck` primary on screen), **Allow for this chat** `⌘↵` (secondary; a Squeak chat's tool approval only, never on a plan or a question or a Conductor chat; the host keeps an allow rule, listed and removable under Rules in the inspector; an older host answers "Update Squeak's service to allow for the whole chat"), **Deny** `⌫` (destructive style, right-aligned, apart from Allow). The bare keys work only while the composer is empty or focus is outside a text field; with words in the composer ↵ = deny with that reason, and the ⌘ forms (`⌘↵`, `⌘⌫`) still work. |
| **Plan**          | "Claude's plan", then the plan's title in `muted`                                            | numbered steps (13.5/20), files-touched chips, "Approving switches to Accept edits"                                                                                                           | **Approve plan** `↵` (primary; `⌘↵` and `⌘⇧↵` too), **Keep planning** `⌫` (secondary; with words typed it sends them as the note)                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **Question**      | the question                                                                                 | options as full rows: letter in a `radius-chip` square, title, `recommended` in `muted` (not pre-selected, §8.4), bare `1–9` shortcuts (`⌘1–9` too) under the same composer rule, `0` = Other | none; a choice sends. Multiple questions: ←/→.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

After an answer the card collapses to a receipt line (`✓ Allowed once · 14:06`, `✓ Plan approved`, `✓ Answered B`), not tappable again, and the left edge goes. A tool approval that Squeak cannot give (Conductor chat, Mac-only) says so and offers no button (§8.2); its title is "Waiting for your approval".
Only one primary on screen at a time: while a card is up, **the duck primary moves to Allow once / Approve plan and Send is disabled**; it moves back when the card is answered.

##### Dock: background work, queue, composer

- **Live row** (32pt, only while a turn runs; see Transcript), then the **background strip** (30pt, only while something runs): "Background" + one chip per duckling/shell (its mark: the loader, `circle-x`, or a `subtle` `circle-check` once finished; name, what, age) + chevron. Details open under the strip.
- **Queue** (§8.5, unchanged rules): oldest first under "Queued · Claude reads it after this turn"; each card: text in two lines, **Steer** (secondary: Codex takes it into the turn; Claude's turn is interrupted and it starts next), ⋯ (Edit, Delete). Keys on a focused card: `E` edit, `⌫` delete, `↵` steer.
- **Composer:** `surface`, `line-strong` border, `radius-card`, 14/22 field, then a control row in the order the work goes: attach (paperclip), **model**, **effort**, **mode chip** (Ask, Accept edits, Plan, Skip approvals: the plan toggle is one of its four, ⇧Tab), space, `ctx 62%` (tabular), dictate, **Send / Queue / Stop** (30pt round). **Job:** left to right is what you choose before you send, ending at the one button that sends. A Fast toggle is not shown: Squeak's hosts have no such mode to switch. The queue sits above the composer as before (below). Glass is allowed here on macOS 26 (§5); the mock shows the opaque fallback.
- **State-aware placeholder:**
  | State | Placeholder | Round button |
  |---|---|---|
  | idle | `Message Claude in mallard` | Send (duck) |
  | working | `Add a follow-up. Claude reads it after this turn` | Stop (`negative` square on `surface-raised`) when empty; **Queue** once typed; ↵ queues, ⌘↵ = Steer (hint `↵ queue · ⌘↵ steer`) |
  | needs approval | `Allow or deny above, or tell Claude what to do instead` | Send, disabled |
  | plan ready | `Adjust the plan, or approve it above` | disabled |
  | question | `Answer above, or write your own answer` | disabled |
  | Conductor chat, Conductor holds it | `Message goes into Conductor's window` (existing reply path, §CLAUDE) | Send |
  | host down | `Squeak's session host isn't running` | disabled, one action: Start |
  A one-line hint under the box lists the live keys for that state (fixed height, so nothing jumps).
- **Mode chip** (⇧Tab cycles Ask → Accept edits → Plan → Skip approvals): glyph + word, `radius-control`, a 12% tint of the colour with a 30% border, text in the colour. The colours are the state tokens reused, with no `mode-*` tokens; never colour alone, the word is always there. Skip approvals asks one sentence of confirmation the first time per workspace, no scare copy.
  | Mode | Word | Glyph | Colour (state token, reused) |
  |---|---|---|---|
  | ask | Ask | shield | `muted` (neutral) |
  | accept edits | Accept edits | pencil | `done` |
  | plan | Plan | list-checks | `working` |
  | skip approvals | Skip approvals | zap | `error` |
- **Model picker** (⌘/): Conductor's catalogue as the Mac lists it, favourites first, filter field, "More models". **Effort** (⇧⌘E cycles): the levels the model takes. Changing either mid-turn applies next turn; the chip says so in its tooltip.
- **Attachments:** paperclip or drop or paste; a tray of thumbnails (x on each) above the field; same `.context/attachments/<id>/` rule as the phone (§8.5). Long pasted text becomes an attachment chip.
- `/` opens slash commands (`/clear`, `/compact`, `/restart`, plus skills), `@` mentions files.
  **Suggestion list** (both): a compact popover, 320pt wide (never wider than the composer), `surface` with a strong hairline and
  `card` radius, sized to its rows (28pt in chats, 38pt in the Room) and scrolling past six. It opens **above the field's box**, its
  bottom edge 6pt clear of the box's top border, so the field and the text being typed are never covered; its left edge sits at the
  typed `@` or `/` character, clamped inside the composer. The selected row's highlight spans the full row width. Up/Down, Return
  or Tab to pick and Esc to close work from the field, which keeps the keyboard throughout.

##### Terminal panel (⌘J)

A built-in terminal. It lives in the **bottom dock zone** by default (under the chat, full column width), and each shell is a tab that can be dragged to any zone; the toolbar's terminal icon and ⌘J toggle it, closed by default and remembered.

- **Size:** a hairline drag handle on the top edge (same rules and `Tokens.Divider` as the pane handles, resize up/down cursor, double click restores 240); height 120pt to 60% of the column, remembered. Panes and chat keep their place above it.
- **Tabs:** a 32pt strip (the chat tabs' look, 24pt tabs, `selected` fill): the shell's own title (else the shell's name, `zsh 2` for later ones), a × on the selected or hovered tab, **+** and a hide ×. ⌃⇧` adds one from anywhere (⌘T is always a new chat tab, even with the terminal focused), ⌘K clears it (screen and scrollback) and keeps its other meaning (search) anywhere else. Collapsing the panel (⌘J, its chevron, closing the last tab) moves the keys to the message field; a hidden terminal never holds them. Closing a tab ends its shell; only when a process other than the shell holds the terminal does it ask ("Stop what is running here?", names the process).
- **One terminal per stream** (its folder), kept alive while the app runs: switching chats of the same stream keeps it, another stream gets its own, and hiding the panel hides it only. A shell that exits takes its tab. Shells end with the app (their process groups get SIGHUP on quit); Cmd-Q, which only closes windows, leaves them running.
- **Unavailable:** a chat with no local folder (or whose folder is gone) shows the panel with one line saying why.
- **Shell:** the login shell (`$SHELL`, else `/bin/zsh`, `-l`) in the chat's folder, `TERM=xterm-256color`; SwiftTerm (MIT, credited in `THIRD-PARTY-NOTICES.md`), 10,000 lines of scrollback, copy/paste and selection as macOS does them, links open with ⌘-click, the cursor is a blinking block (the system blink) in `terminal-cursor`, the character under it in the terminal's ground (`TerminalCursor`).
- **One colour for the right panel (owner 2026-11-09):** the inspector's upper part (tab row, filter field, All files / Changes / Review lists, the review tray) and its lower part (terminal tab row and the terminal) are all `bg`, the terminal's own ground (`terminal` background = `bg` in dark and light); the old `sidebar` tint is gone from the panel. Dividers stay one 1pt `line`.
- **Look:** ground = `bg`, a 8pt inset; JetBrains Mono 12pt (bundled; `mono` falls back to the system face); colours are the `terminal-*` tokens (§11), the warm neutrals of §3.2. Dark and light follow the window.

##### Right panel: the Pond panel and the Code view (owner 2026-11-10)

Squeak is a place to see who is working and what needs you, not a code editor, so the right panel opens on the **Thread tab** and the code tools sit behind a **Code** button. The top bar's words, **Thread**, **Pond** and **Code** (14pt, `selected` fill on the current one), switch between them; ⌥⌘C does the same from anywhere (it also opens a closed panel on Code). The choice is remembered by the window. Opening a diff tab, a tab shortcut (⌥⌘1–3) or "What changed" switches to Code by itself; closing the panel and reopening it keeps the last view.

**Pond tab, dashboard and Thread tab (owner 2026-11-16).** One rule: the pond **dashboard** (the centre page, Pond overview) is where a pond is *managed*; the **Pond tab** is ambient awareness of the pond while you work; the **Thread tab** covers the one thread open in the centre. The right zone's tabs run **Thread · Pond · Code**, and Thread is selected when a chat opens (a fresh or reset layout, and an older save that was still the untouched default; any other saved arrangement keeps its own selection, and an old save gains Thread in front of Pond). All of it is soft cards on `surface`, no borders, no mono chips; a section with nothing to show is left out, never an empty heading. `Thread` uses a speech-bubble symbol (the closest SF symbol to Lucide message-square) in the tab strip and the Window menu; it has no shortcut.

The **Pond tab** is a compact, live glance at the pond of the thread on screen (else the open pond), decided in `PondGlance` (SqueakMacCore, tested):

- **People.** Members with avatars (online dot, a duck ring on you) and one line of what each is doing ("Working on X", "2 threads working", "1 thread needs them", "Online", "Last seen 3 h ago"), most active first: more working threads, then more waiting, then online, then you, then name.
- **Now.** Threads working or waiting on someone in this pond, waiting first then working (newest first inside each), each with whose it is and the state mark (the working glyph, the waiting mark); a click opens the thread (in the centre if it is a chat on this Mac, else the pond's thread page).
- **Recent.** The last six events as short sentences with a relative time ("X started …", "Y finished …"), from the pond's own ripples and this Mac's chats the pond does not list.
- **Footer.** "Invite" and "Open dashboard".

It carries nothing about the current thread (that is the Thread tab) and no link to Code. **The Pond tab never docks in the centre:** dragging it onto the centre strip opens the pond dashboard instead (`DragScope.opensPondDashboard`), the "+" menu of the centre does not offer it, and an older save with it in the centre moves it to the right zone.

The **Thread tab** shows the thread open in the centre, live, decided in `ThreadGlance` (SqueakMacCore, tested); with no thread on screen a quiet "Open a thread…" line:

- **Header and Needs you.** Title, state mark, "Working · Claude · Opus 5"; while the thread waits on you, its question, approval or plan card answers inline (moved here from the old Pond panel), with "Tell it to stop retrying" for a loop.
- **Who.** Owner, people who took part, and who is watching now (typing says so), from the pond's thread and presence; a thread no pond holds is just you.
- **Running.** Ducklings and background commands with their status, and the queued messages (at most three shown).
- **No file list.** File-level change detail belongs to the Code tab only (owner, 2026-11-16: the numbers were the whole workspace diff, not this thread's). The header carries at most one quiet `subtle` line, "35 files changed", that switches to Code: no file names, no +/− counts.
- **Controls.** Approvals (the composer's mode chip), the model menu, the private switch for your own shared thread, and "Share with <pond>" for a Squeak chat the pond does not hold yet.

The Code view is the inspector as before: the upper All files, Changes and Review tabs and the lower Setup, Run and Terminal part (⌘J).

##### Pond home, the sheets and a member's thread (2026-11-10)

On for everyone (`docs/ponds.md`; `SQUEAK_FLOTILLA=off` is the off switch). Every project is a pond from the moment it exists; one only this Mac can see is a local pond and shows the same page with one quiet line, "Only this Mac can see this pond until you invite someone." **Invite** is the only step to share it (signed out of the Squeak account it signs in first; with no cloud it says so in a sentence). With the routes absent (the switch off, an older host) a project row folds its threads as before.

**Pond home (dashboard redesign, 2026-11-11).** Clicking a project row opens its overview. The page uses the existing adaptive product neutrals, system fonts, soft cards and duck primary action. A 1200pt maximum content area has 32pt outer spacing (20pt below 600pt). The identity card shows the pond tile, “Pond overview”, a 28pt project name, Invite, Share a thread when available, Start a thread when supported, and Settings. Actions move below the identity when needed. A quiet access sentence explains local visibility or the shared pond’s hosting limitation.

- **Overview scopes.** Four native buttons show All threads, Needs you, Working and Shared, with counts from the same deduplicated rows as the stream list. Selecting one filters the list; selected uses the neutral selected surface and an accessibility selected trait. Needs you is one rule (below, "One rule for Needs you"): it lists a failed thread the person has not yet seen, a Closed Duck's included, beside what waits on an approval or an answer. Clicking the tile filters the Ducks list to those rows, each a tap from opening; a failed row says why (the failure's own words) and has Dismiss. The warning triangle only marks the Needs you scope when its count is nonzero. Counts use tabular figures. Tiles span four equal columns, or a balanced two-by-two grid below 650pt.
- **Streams & threads.** A New stream action uses the normal New stream page. A short explanation makes the working model explicit: local threads in one stream share files; shared threads can run on a different Mac. Search matches every word across stream/branch, title, provider and participant names, ignoring case. Search and scope intersect. An active filter shows the visible/total count and Reset. Stream cards retain newest-first ordering, show a branch glyph, name, count, the git branch in mono beside the name when it differs and the folded mark. Empty streams remain in All and can be found by name; their New thread action opens that stream. Each thread row shows its provider, title (up to two lines), the existing mark with a readable state sentence, age, participant stack and opening chevron. Shared threads also name their reported Nest (This Mac for a locally hosted thread, the host’s machine name for another Nest, or From the flock when unknown). Hover and press use neutral surfaces. Local and remote routing, live avatar rings and sharing are unchanged. Other Macs’ unmatched threads remain under From the flock.
- **Flock and Ripples.** At 900pt of available page width, a 260pt support column sits alongside the stream list; below that, it stacks underneath. Flock keeps native member-removal permissions and confirmation, online presence, roles, nests and participation counts; detail text wraps. Ripples shows the real activity or “A quiet pond” with a short explanation before the first event.
- **Attention and empty states.** Owner-visible join requests retain Approve/Deny above the columns. A new pond explains how to start; a search with no matches offers Reset filters. An empty state never offers Start a thread when the pond cannot host one. Errors remain the host’s own sentence below the identity card.
- **Access.** Native buttons and text fields preserve keyboard behavior; section headings, scope selection, search/clear controls, icon actions, states and participant names carry accessibility labels. State is communicated in words as well as glyphs. Both appearances follow the same hierarchy; the layout adds no motion or transparency.

**Sheets** (440pt, `surface`): **Share this pond** (the project becomes a pond; you are its owner), **Invite** (a Member or Viewer picker with what each can do, then the **short code** — six characters, `K7P-4QD`, in a one-off 28 mono semibold type, tracked +2 (`Typo.shortCode`) on a `selected` field — with a visible **Copy** that turns to "Copied" and a live "Expires in 9:42" that counts the 10 minutes down and, once lapsed, strikes the code through and offers **Make a new code**; under it "The code works once, for 10 minutes." and a quiet **Share a link instead**, which swaps the sheet to the long invite: link, code and QR, "Expires in 59 min · joins as member"), **Join a pond** (from Create: type the code or paste a link, **Ask to join**, then "Waiting for the owner to approve" with the matrix glyph, **three matching words** in `heading` mono on a `selected` field with "Ask <owner> to check these three words match on their screen.", and "You're in <pond>" with **Open** once approved). The owner's approval card shows the same three words above Role / Deny / Approve ("Check that these three words match on both screens before you approve."); the web guest page shows them on its waiting screen and has a code field (placeholder `K7P-4QD`) where it used to say "Open an invite link". Words are plain lowercase nouns, joined by " · ", selectable.

**A thread from someone else** opens in the centre as the normal transcript (messages, thinking and tool rows, "Changed 4 files, +120 −30"), driven by the host's events: read again from the last `seq` whenever the pond's stream says it changed, plus a minute's safety read. Each message of the Flock carries the sender's name above it. The composer is the chat's: ↵ queues, ⌘↵ steers, hinted under the box while the agent works; a Viewer's is disabled ("Viewers can watch, not message"); a line above it says who is typing. A question's card shows options and an Answer field; typing holds the question and everyone else sees "Aarav is answering" and cannot answer until it lapses (30 s, renewed while typing). **An approval is shown, never answerable**: an amber `triangle-alert`, the action, and "Waiting for Aarav to approve" (the starter approves on their own Mac). **There is no stop control**, and no Stop shortcut works here. The thread's starter has a **Private** switch in the header; others see who else is looking (small avatars).

**Colour on Pond surfaces (a separate pass, 2026-11-10; drop it and the surfaces fall back to the neutrals above).** Duck yellow is the accent and only that: the **selected pond** (a 3pt bar at its sidebar row's edge), the **primary buttons** on Pond surfaces (duck fill, ink label, 12.90:1, in light and dark; elsewhere §8.9's primary is unchanged) and **your avatar's ring** (2pt). The accent is `duck` on dark and `duck-text` on light, because `duck` on a light ground is 1.37:1 and a bar or ring has to be seen (§3.4); duck is never a warning or a count (yellow marks unread only, §3.3). Each pond has a **soft tint** derived from its id (FNV-1a hue, saturation .28 and brightness .96 in light, .40 and .30 in dark, never in the duck's hue band 25 to 75), on its sidebar icon and on its home's header card; `ink` on every tint is at least 4.5:1 (tested for 400 ids). People are **avatars**, not mono icons: a soft disc of one of six hues (none a state colour), the initial in `ink`. Pond surfaces use soft `surface` cards and no borders.

##### Inspector (⌘⌥B)

Tabs, in order: **All files**, **Changes**, **Checks**, **Review**, **Setup**, **Run** (a scrolling strip when the pane is narrow). **Job:** a stream's tools sit beside the chat, one tab each, so nothing needs a sheet. Checks, Setup and Run are for a chat Squeak runs (a Conductor chat has the other three). The inspector opens at 30% of the room beside the sidebar (the centre keeps 70%, minimum 420), 280–560 once dragged. Shortcuts ⌘⌥1…6 follow the order. There is no Activity tab (removed in phase 2): the steps are the transcript's own tool rows and the live row, background work is the strip above the composer, a waiting chat says so in its card, and Rules moved to the chat's header (below). Squeak's marks stay.

- **Checks:** the old PR tab, renamed for what you look at: "Pull request #9", its chip, the checks mark, the mergeable line, branch line and actions.
- **Review:** the diff comments waiting to go to the chat (each with its file and line, removable), **Send to chat** and Clear; empty, it says where comments come from.
- **Setup:** the stream's setup log inline (mono, selectable), following a setup in progress; replaces opening a sheet for the common look.
- **Run:** Running / Not running, its port, **Run / Stop**, **Open localhost** and the tail of the run script's output.
- Not yet (no content in Squeak): **Artifacts**, **Browser**.

- **Background strip:** one chevron. Collapsed: one 32pt line, the `layers` icon, "Background", a summary ("1 duckling · ended", "2 ducklings, 1 shell · 1 running") and, with one or two tasks, a chip each. Expanded: that header, then one list, a row per task: kind icon, title, status mark (loader, `circle-check` `subtle`, `circle-x` `negative`), time, and a chevron that opens a duckling's steps; no chips and no second header.
- **Changes:** "6 files · +142 −38 · vs master"; file rows (status letter M/A/D, path truncated from the start, `+/−`); one file's diff open under its row; Squeak's rule stands: diff against the base branch **including untracked files** (§CLAUDE). No commit/PR buttons here (they are the header's and the PR tab's). **Review comments:** in an open diff the line-number gutter shows a `plus` on hover; a click opens a comment box under the line (shift-click another line extends it to a range; Return adds it, Esc cancels). A saved comment sits under its last line in a `surface-raised` card with a remove `x`, and the gutter shows `message-square` there. Comments collect in a **tray** pinned under the file list (`N review comments`, chevron to list them, Clear, **Send to chat**, the one primary in the tab). Send makes one message, `Review comments on your changes:` then for each `path:line` (a range `12-14`, a removed line `12 (removed)`), the quoted code as `> ` lines (8 lines and 200 characters at most) and the comment, and sends it through the chat's normal reply path (a Squeak chat or a Conductor chat alike; queued behind a working turn, the composer's own draft untouched). The tray clears only when the send was accepted; a refusal is shown in its own sentence and the comments stay.
- **Rules** (the chat's header, a Squeak chat only): **Job:** see and take back what "Allow for this chat" keeps, where the chat is, not in a side tab. A `shield` button (with the count when there are any) opens a popover "Rules": each rule (a tool by name, an exact command, a command prefix) with a remove button; hidden when the host has no rules route.
- **PR** (a Squeak chat only; Conductor's "PR status"): "Pull request #9" and a chip with the PR's own word (Draft, Open, Merged, Closed, nothing else), the checks as a mark (`circle-check` `subtle`, `circle-x` `negative`, the loader; words in the tooltip, none when there are no checks), the mergeable line as a sentence ("No conflicts with master."), the branch line (`ahead/behind · uncommitted · vs base`), then the primary action (secondary button), the other enabled actions as quiet buttons and "Open PR in browser". Without a PR: "This branch has no pull request." and Create PR. Refreshes like Changes (10 s while visible).
- **Files:** for a chat with a local folder, a file browser: a filter field (with a ⋯ menu: Show ignored, Refresh) over the stream's tree, read lazily (a folder is listed when first opened). Folders first, then names (case-insensitive); `.git` is never listed and `.gitignore`d entries only with Show ignored (then in `subtle`). Rows are 24pt: chevron, `folder`/`file-text` icon, name (`body`), and at the right a changed file's status letter (M/A/D/R, as in Changes) or a small `muted` dot on a folder that holds one. Typing in the filter replaces the tree with a flat list of matching paths (every word, anywhere in the path, name matches first); Return opens the first. A chat with no folder on this Mac keeps the changed-files list. **Viewer:** a click opens the file in the centre as a tab in the chat tab strip, after the chats and a hairline: `file-text`, the name in mono, a `muted` dot while edited, a close `x`. It replaces the transcript until a chat tab (or another chat) is chosen; the open files stay. Header: the path (mono, truncated from the start), **Edit**/**Done**, **Save** (⌘S, primary while there are edits), open in the default app. Read-only: JetBrains Mono 12 on `bg`, line numbers in `subtle`, no wrapping, no syntax colour (a grammar per language is not worth it); Edit makes the same view editable. A save is **refused if the file changed on disk since it was opened** (a banner: "This file changed on disk since you opened it." with **Reload**, and **Overwrite** while there are edits); a file nobody edited here follows the disk by itself, an edited one is flagged. Closing a tab with edits asks "Save changes to X?" (Save / Don't save / Cancel). Images (up to 25 MB) are shown; a file over 2 MB or a binary one opens in its default app instead, with a line under the tree saying why. Paths never leave the workspace folder (no `..`, no symlink out). **Managing files:** a `plus` menu in the filter row, the tree background's and every row's context menu give New file / New folder (an inline name field in the tree), Rename (also Return on the selected row), Move to Trash (also ⌘⌫; never a permanent delete, a confirm names the item and, for a folder, how many items it holds; the workspace folder and `.git` are refused), Copy path / Copy full path and Reveal in Finder; a row drags into a folder to move it, and files dragged from Finder are copied in (a name clash adds " copy"). Names may not be empty, hold a slash, be `.`/`..`/`.git` or already exist, and no operation leaves the workspace (symlinks included); open tabs follow a rename or move, and an item with unsaved edits asks to save or discard first. A refusal is one calm `negative` line under the tree. The filter field's **Names / Contents** toggle switches to a search of the files' text (`git grep`, first 200 hits as file, line and snippet; a click opens the file at that line).
- **Background work** (formerly the Activity tab): ducklings and shells are the chips of the strip above the composer (the same marks as a chat's, name, age, one line), opening their own steps as a tab in the centre strip (below); finished ones stay 10 min with a `subtle` `circle-check` and the word "Finished", never "done" (matches `background-work.ts`).

##### Git and stream lifecycle (a Squeak chat; the host does the work, `src/native/git-actions.ts`)

- **Header cluster**, in place of the branch chip: branch (mono), `↑2 ↓1` against the base (zeros left out), **one action that follows the state** and a ⋯ menu with all of them. No PR: **Create PR** (once there is something to put in one). PR open: **Resolve conflicts**, else **Fix errors** (failing checks), else **Commit & push** (uncommitted work), else **Merge**; a draft, running checks or a merge GitHub has not worked out have no button, the checks mark says it. Merged and closed are a quiet `muted` word. The action is a _secondary_ button: the composer's Send keeps the one duck primary. The menu lists Commit & push, Create PR, Fix errors, Resolve conflicts, Review, Merge (each disabled unless the state allows it) and Open PR in browser.
- An action sends its prompt (the project's own wording, else the default) to the chat as an ordinary message, so it shows as the person's message and queues behind a working turn. **Merge** asks first: a sheet "Merge #9?" naming the method (the project's: Squash and merge / Create a merge commit / Rebase and merge) and the base; the host refuses a draft, conflicts, failing checks, and the refusal is shown in the sheet in its own sentence.
- **Stream row** (sidebar): a stream still setting up shows the quiet loader in the age's slot, one whose setup failed the `circle-x` mark in `negative`, tooltips "Setting up" / "Setup failed"; a running run script adds its port (`:3010`, mono `subtle`). **Context menu:** Run / Stop run script, "Open localhost:<port>" while it runs, View setup log… (a sheet: the log in mono, a Copy button; follows a setup in progress), Archive stream… A refusal is shown as a sentence; a stream with uncommitted work is explained ("Archiving removes the folder and those changes with it") and offers **Archive anyway** only in a second dialog.
- **Archive and the Archived page** (2026-11-13). Every thread has Archive or Unarchive in its right-click menu beside Rename, wherever threads are listed (sidebar rows, chat tabs, pond page rows, Main chats, shared-pond threads), and in the Chat menu as "Archive Thread" / "Unarchive Thread" (⇧⌘A) for the open thread. What it means depends on the thread: a Squeak chat is archived by the session host (refused while it works or waits); a Conductor, terminal, Codex or other thread is hidden in Squeak only (the daemon's `archived-sessions.json`; Conductor's database and the agent's files are never touched); a thread someone else started in a shared pond is hidden from your view only (stored on this Mac), never from them. Archived threads leave every list, count and notification. "Archived" is the last row of the sidebar, above the footer, always there: 32pt, muted, the inbox glyph, "Archived (n)" once anything is archived and plain "Archived" when empty. It opens the Archived page in the centre: title, one explanatory line, a search field ("Find an archived thread or pond", every word, title or pond), then soft `surface` cards grouped by pond (ponds by their newest archived thread, threads newest archived first), each row a duck, the title, how long ago, **Open** (a Squeak chat opens read-only with Unarchive where the composer was) and **Unarchive**. A pond's own page keeps its folded "Archived threads (n)" section, shown only when it has some. The sidebar has no multi-select, so there is no bulk archive. The iPhone swipes a chat row to Archive (docs/remote-channel.md, "Archiving a chat from the phone").
- **Pond settings** are a page in the workbench centre (project row's context menu → Pond settings…, or the gear beside Invite in the pond page's header), not a dialog. Top bar: a back button "← <pond name>" (Esc too) to the pond page, then the title "Pond settings". One column, 680 wide, saved as you change (no Save button; text fields save after a short pause and when you leave). Sections in soft `surface` cards: **Look** (icon, colour, labels), **Streams** (the base branch new streams start from, where stream folders go, branch prefix, merge method; each field shows where its value comes from, "from conductor.json" or "default", as the host reports it), **Scripts** (setup, run, archive), **Flock** (the pond page's member cards, with Invite), **Agents** (review model, the prompt for each action, routines, backlog) and **This Mac** (Show in Finder, Hide pond as a switch, and "Remove from Squeak…" with a confirmation that says its folder and files stay where they are; the host refuses with a plain sentence while a chat of the pond is working or waiting). Refinement (2026-11-11): a 780pt maximum column, pond identity/title, section descriptions and wrapping jump links for Appearance, Streams, Scripts, Flock, Agents and This Mac. The back bar explains autosave; errors wrap inline above the sections. Appearance has wrapping colour swatches with a selected checkmark and an explicit Add label action. Action prompts are behind a disclosure, leaving review defaults, routines and backlog easy to reach. The project folder is selectable; removal has its own explanatory group and retains confirmation. Editors have explicit accessibility labels.
- **Sign in page.** "Sign in to Squeak" is a page in the workbench centre (route `.signIn`, `SignInPageView`), like Pond settings, and every sign-in entry opens it instead of starting the browser: Settings › Account, the setup step, an Invite that needs an account first, the Mac menu's "Sign in to Squeak…". Top bar: a back button "← <where you came from>" (Settings, Setup, the pond's name or Dashboard; Esc too), no title. One column, 520 wide, a `surface` card under the title and a line saying it is optional. Choices: "Continue with Zoho" and "Continue with Google" (primary), "Email" (secondary). Email opens the same hosted page, because the account service is Catalyst's hosted login and has no email-and-code API a native client can call; the hosted page cannot be told which provider to show, so the waiting line says what to pick. Pressing one opens the browser sheet anchored to the exact window showing the page (never a guess at the key window); the card then reads "Finish signing in in your browser" with a small loader, "Choose Zoho there." and Cancel (ends the browser session and returns to the choices). On any ending (signed in, cancelled, error) Squeak activates and its window comes to the front: signed in shows the avatar, "Signed in", the email and Done (back, and an Invite that waited continues); an error shows the plain sentence in `negative` and "Try again"; cancel returns quietly to the choices. The same return applies after the profile-photo page. The page's state machine is `SignInPage` (SqueakMacCore).

##### Create: New pond, New stream, New thread (replaces the New chat / New workspace sheet and the Create page, 2026-11-11)

Three separate, very simple pages in the workbench's centre, each one job. Nothing else sits on them: no pond or stream pickers on New thread, no Conductor form (a Conductor chat is reached through its ticked workspace). Squeak's own are **threads**; "chat" is only Conductor's. Every field and button is one the host already answers: create project, clone, join a pond, make a stream from a base, a branch, a pull request or an issue, start a thread.

- **New pond** (the sidebar's top "Create"): title "New pond"; a name field; three large choices: "A folder on this Mac" (folder picker, the name fills from the folder), "Clone from GitHub" (URL field), "Join with an invite" (code field); one primary button "Create pond" (or "Join pond" for the invite choice). Nothing else.
- **New stream** (the "+" next to a pond): the pond shown as plain text at top; a "Branch name" field (the git branch the stream gets) prefilled with a bird name (the host's duck-theme order, the first one the pond does not use); "Start from" showing the default branch, with a "Start from…" link opening a small menu: another branch / a pull request / an issue; one button "Create stream". On success the stream opens on New thread with the message box focused (an issue's suggested first message fills it). The pond's menu opens the same page with the choice already made, and the title says it: "New stream", "Open stream", "Open pull request", "New stream for issue"; where the name comes from the source (an opened branch, a pull request) the name field is hidden; everywhere else the typed name is the git branch's exact name. The source is picked from a list, never typed blind: Open stream (from a branch) and "another branch" show a searchable list of the pond's branches (newest first; ones already open in a stream are disabled and say "already open"; a small "Fetch" button refreshes from origin), a pull request or an issue a searchable list of "#number title · author · age". When GitHub is out of reach the list gives way to the host's one quiet reason line and a field to type a number. Loading and empty states are one quiet line each. A pond made from a folder or a clone takes the typed name as its display name.
- **New thread** (the "+" on a stream, ⌘N): just the message box, with the breadcrumb "pond › stream" above it; one chip row below: the agent and model chip (Claude or Codex, and the model), an "Options" chip folding presets, thinking, plan first, "Split the work" (Claude only, hidden for Codex: this model plans, a Code and a Run commands duckling, each Same model or Sonnet/Haiku/Opus/Fable, write code and run commands) and attach image; ↵ starts (⇧↵ newline). Button and hint say "Start thread". It is ONE component (`NewThreadComposer`): the quick panel (QuickNewThread) and the menu-bar popup use it with a compact "pond › stream" picker replacing the breadcrumb, defaulting to the most recently active stream.

- **Where a new thread starts ("In:").** Threads start in **Main** by default: ⌘N inside a pond (the open chat's, else the pond on screen), the pond's "+"/Start a thread and Main's own "+". The place line above the message box reads "pond › In: Main · branch ▾" (chip, `radius-control`, `surface-raised`); its menu lists Main, the pond's streams newest first, then "New stream". A stream's "+" stays in that stream; ⇧⌘N (New stream) is unchanged; an agent's `start_chat` keeps the parent's folder. **Main busy:** when another thread is working or waiting in Main (the sidebar's own isActive, plus blocked), one `meta` line sits above the composer, "Main is busy with 'title'. Start in a new stream?", with two quiet text buttons, "New stream" and "Stay in Main". It never switches by itself: Main stays chosen until the person picks.

Tokens: the page title is `title` 26pt semibold, the column 560pt (720pt for New thread), fields and chips are `radius-control` on `surface-raised`, one `primary` button at the trailing edge of the last row; errors are one `negative` line with Report problem.

##### ⌘K palette (mock f)

640 wide, 120 from the top, `radius-panel`. Groups in fixed order: Chats, Streams, Actions (no "Needs you" group; chats newest first with the same marks; `waiting` etc. filter; each result newest first; typing filters and ranks by match, then recency). Each row: mark or icon, title, muted context, shortcut keycaps. `↵` open, `⌘↵` open in a new tab, `>` actions only, `@`/`#` not used. Same search grammar as the phone's dock where it applies (state words, `claude`/`codex`, `project:`).

#### A shared pond is a pond (threads someone else started)

A pond someone shared with you works exactly like your own: the same sidebar tree (the pond carries its sharer's initials badge), pond page, thread rows, 44pt header, 36pt tab strip, transcript, composer and Changes. There is no separate guest view and no banner about who may do what (`PondThreadView` is an adapter that feeds the normal chrome; `ThreadAccess` in SqueakMacCore holds every rule).

- **Marked as shared:** a thread that is not yours shows its starter's avatar (22pt in the header, 16pt in its tab) and the line "<name>'s thread · runs on their Mac" (`footnote`, `muted`), with the same text in the tab's tooltip. A thread of yours shows neither.
- **Controls follow role:** a member (or the owner) messages, steers, answers and reads Changes on someone else's thread. A viewer watches: the composer is one muted `footnote` line, "You can watch this pond". What the starter keeps (Approve, Stop) is drawn disabled, in place, with the tooltip "Only <name> can approve on their thread" / "...stop on their thread"; a thread that runs without asking closes the composer to everyone but its starter, with its reason.
- **Group chat:** once more than one person has spoken in a thread, each human message carries a 22pt avatar beside it: yours on the right, everyone else's on the left, the name (`meta`, `muted`, "You" for yours) once per run of consecutive messages from one person, the avatar on the first message of the run and an empty gutter of the same width after it. The avatar is initials (first and last word) on a soft colour derived from the member id, never in the duck's band (`PondTint.hue`, the same pastels as ponds); an account photo replaces it when the Mac can read one. The agent's replies, steps, questions and approvals stay full width. A thread with one person speaking is drawn exactly as before.
- **Names:** nobody types a name. A person is called by their Squeak account (Zoho, Google or email sign-in); the join form has no name field and says "Sign in to Squeak to join a pond. Your name comes from your account." when signed out. A member with no verified account reads "Signed-out member".
- **Sidebar rows:** a thread someone else started is a row under its pond, 32pt like a chat's: the duck, the title (`body`, `muted`; `label` and `ink` while it waits on you), the starter's 16pt avatar, then the state mark or age. A finished thread leaves after a day; an approval waiting on the starter adds no mark (its tooltip says who).
- **Changes:** the header's layers button opens a 360pt read-only pane on the right with the normal Changes rows and diff lines (no comment gutter). It reads "Asking <name>'s Mac…" until the starter's Mac answers, and `warning` text when that Mac is offline.
- **Run on the owner's Mac:** in a shared pond the place line is "<pond> › Runs on <owner>'s Mac" (a menu with "Run on this Mac" when both exist; plain text when the pond has no remote or this Mac lacks the project). Starting there has no stream picker and no Private switch, and the thread opens when the owner's Mac has made it.
- **Place line:** "This pond has no Git remote, so new threads run on <owner>'s Mac" is one fixed line, not a notice, and it never moves the layout.

#### Keyboard map (Conductor's where it exists; ⌘. is stop, as macOS means it)

| Area      | Action                                                                                   | Keys                |
| --------- | ---------------------------------------------------------------------------------------- | ------------------- |
| General   | Palette · Settings · Shortcut list                                                       | ⌘K · ⌘, · ⌘⌥/       |
| Panes     | Sidebar · Inspector · Terminal                                                           | ⌘B · ⌥⌘B · ⌘J       |
| Panes     | Sidebar (alternate)                                                                      | ⌘\                  |
| Panes     | Code view or Pond panel (right panel)                                                    | ⌥⌘C                 |
| Panes     | Enter or leave full screen (the green light too)                                         | ⌃⌘F                 |
| Panes     | Minimize the window (system item; off in full screen)                                    | ⌘M                  |
| Panes     | Close the window (⌘W closes the tab first)                                               | ⇧⌘W                 |
| Panes     | Zen mode (both side panes away; again restores)                                          | ⇧⌘.                 |
| Stream    | New chat · New stream                                                                    | ⌘N · ⇧⌘N            |
| Stream    | Open session 1–9                                                                         | ⌘1–9                |
| Stream    | Dashboard                                                                                | ⇧⌘H                 |
| Stream    | Previous · next stream                                                                   | ⌥⌘↑ · ⌥⌘↓           |
| Stream    | Move the open pond up · down in your order                                               | ⌃⌘↑ · ⌃⌘↓           |
| Stream    | Pin · mark read or unread (focused sidebar row)                                          | P · R               |
| Chat tabs | New chat tab · reopen closed tab                                                         | ⌘T · ⇧⌘T            |
| Chat tabs | Close tab (⌘W closes the window)                                                         | ⇧⌘W                 |
| Chat tabs | Next · previous tab                                                                      | ⌃Tab · ⌃⇧Tab        |
| Chat tabs | Move the open tab left · right along the strip                                           | ⌃⇧← · ⌃⇧→           |
| Chat tabs | View all changes (diff tab)                                                              | ⇧⌘G                 |
| Composer  | Send (idle) · queue (working) · newline                                                  | ↵ · ↵ · ⇧↵          |
| Composer  | Steer into the running turn                                                              | ⌘↵                  |
| Composer  | Model picker · next thinking level · attach · dictate                                    | ⌘/ · ⇧⌘E · ⌘U · ⇧⌘D |
| Composer  | Cycle permission mode                                                                    | ⇧Tab                |
| Chat      | Stop the turn                                                                            | ⌘.                  |
| Chat      | Next chat that needs you                                                                 | ⌥⌘L                 |
| Chat      | Expand or fold every step                                                                | ⌃O                  |
| Composer  | Focus the message field                                                                  | ⌘L                  |
| Chat      | Fork this chat at its latest message                                                     | ⌘⌥↵                 |
| Chat      | Archive or unarchive this thread                                                         | ⇧⌘A                 |
| Cards     | Allow once · allow for this chat · deny                                                  | ↵ · ⌘↵ · ⌫ (⌘⌫)     |
| Cards     | Approve plan · keep planning                                                             | ↵ (⌘↵, ⌘⇧↵) · ⌫     |
| Cards     | Answer a question · other                                                                | 1–9 · 0             |
| Inspector | Tabs in order (All files … Run)                                                          | ⌘⌥1 … ⌘⌥6           |
| Git       | Create PR · commit & push                                                                | ⌘⇧P · ⌘⇧Y           |
| Git       | Merge · fix errors · review                                                              | ⌘⇧M · ⌘⇧X · ⌘⇧R     |
| Git       | Pull latest (a Squeak chat)                                                              | ⇧⌘L                 |
| Terminal  | New tab (anywhere) · clear · back to message field (terminal focused; ⌘W closes its tab) | ⌃⇧` · ⌘K · ⌃`       |

⌘K is the palette (it no longer focuses the sidebar search: the palette's "Search chats" item does that); ⌘⌥/ opens the shortcut sheet, which lists every row of this table from one registry (only keys that are actually bound: the ones the window does not take yet, such as quick open and find in chat, are left out until they exist; a test fails if a chord is bound twice in one scope or is missing from this table). ⇧⌘D stays dictation and ⇧⌘/ is macOS's own Help search, so the diff tab is ⇧⌘G and the thinking level ⇧⌘E; ⌘N stays New chat and ⇧⌘N New branch (`ShortcutRegistry` in SqueakMacCore, the same list the palette's keycaps read). The palette also offers actions that would work now: Stop, Approve/Deny (Squeak's own chats), Commit and push and Create PR (a Squeak chat: the host's git actions, with their ⇧⌘Y / ⇧⌘P keys; a Conductor chat: Create PR types the request into the chat, no key), Copy branch name, Reveal folder, Open in Conductor.

Bare card keys work only when the composer is empty or no text field has focus (another field never gives them up); the ⌘ forms work wherever focus is. ⌘, and ⌘Q keep their meaning (§CLAUDE). Existing global shortcuts (peek, show/hide, double-tap Quick message) are untouched.

#### Motion

Uses the §7 tokens and nothing else. `motion-quick` hover/press/toggle; `motion-standard` pane open/close, row insert/remove, sheet, tool expand (height + opacity together); `motion-emphasis` a card that needs you arriving. The loader steps through nine frames of 110ms; the needs-you pulse (1.0s) is only the duck.
**Nothing jumps:** a row changing state cross-fades its mark in the same slot and never changes height (chat rows are 28pt in every state); reserved boxes for the live row, background strip, hint line and tab marks; hover and focus recolour, never move or resize; a streaming message grows only below its own start; the transcript follows new output only while you are at the bottom, otherwise it lets go and shows a "New" pill; a collapsing receipt does not shift what is above it. Reduced motion: the loader holds frame 5, the duck's pulse still, expands and sheets fade, everything readable with zero motion (§7, §10).

#### Tokens used

Brand: `duck` (the single primary: Send, or Allow/Approve while a card waits; Create), `duck-outline` (text on it), `duck-text` (unused on dark). Neutrals (Mac dark set, §3.2): `bg`, `sidebar`, `surface`, `surface-raised`, `selected`, `line`, `line-strong`, `ink`, `muted`, `subtle`. State: `working` (ocean blue), `warning`, `negative`, `done` (unread yellow), `idle`; `success` green and `info` sky are not states; the 28×16 mark slot (§8.1). Shape: `radius-panel` (sheet, palette), `radius-card` (cards, composer, bubbles), `radius-control` (rows, buttons, inputs, chips that act), `radius-chip` (tags), `radius-round` (dots, Send/Stop). Depth: `shadow-float` only on the sheet and palette. Motion: quick/standard/emphasis, the dot-grid loader, the needs-you pulse. Type: the system UI font (Figtree and Inter stay brand material, never in the app) and the new `reading` size for agent text; mono (JetBrains Mono in the mock, as the web fallback of `font-mono`; SF Mono in the app) for paths, commands, diffs, branch names; tabular numbers on every count and time. Icons: Lucide, 1.5 stroke, 14–16.

#### Borrowed, and deliberately different

| From         | Borrowed                                                                                                                                                               | Different here                                                                                                                                                                                                                                                                          |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Conductor    | Sidebar tree of projects/workspaces/chats; chat tabs; right inspector (Changes/Files); ⌘K; its shortcut set; queue + steer; plan toggle on ⇧Tab; city-named workspaces | Birds, not cities; Squeak palette (not stone/rose); status = Squeak's four marks (the same shape idea as Conductor's icon, different colours); no groups, urgency is never sort order; the duck footer; Conductor's own icon marks its chats, none on native ones                       |
| Happy        | 880 column; one-line tool previews; collapsible thinking; approval/plan/question cards as transcript entries; single hover shape; "nothing jumps"                      | Cards keep an amber (approval, plan) or grey (question) left edge and put the one duck primary on Allow/Approve; glyph marks in the age's place, the dot-grid loader for working; no grey/teal; user bubbles right-aligned at ≤85% as on the phone; no monochrome black primary on dark |
| Squeak today | Reply composer rules, queue cards, receipts, diff tints, state rows, copy voice                                                                                        | Window becomes three panes; one newest-first list with marks, no groups; copy says agent/chat/waiting for you/working/finished/failed                                                                                                                                                   |

Voice: sentence case, no exclamation marks, no emoji, the live row names the step ("Editing store.test.ts · 1m 12s"), never "Claude is working", honest receipts ("Allowed once"), the duck never speaks.

**Zen mode** (⇧⌘.) hides both side panes and brings back what was open with the same key (**job:** read or write with nothing beside you). It is ⇧⌘., not ⌘.: ⌘. is Stop, as macOS means it. The **next-thread button** ("Next update ›", "Next request · 3") sits in a reserved dock row, aligned with the composer's right edge, while another thread needs you; one press (or ⌥⌘L) opens the next one that waits on you, else the next unread, after the open chat in sidebar order. Shortcuts that need a feature Squeak lacks are left out of the sheet until it exists: back and forward, theme toggle, zoom, quick open, search in files, add repository, copy link, open-in, toggle edit mode, snippets, copy concise transcript, queued-message keys beyond the ones above, paste as paths. A Conductor chat that blocks inside Conductor shows its card read-only ("Answer in Conductor"), because Squeak cannot give that approval. The sheet and palette scrim is 45% black in dark and 28% ink in light.

---

### 8.11 Menu-bar popup

The popup follows the current Mac workbench: warm neutral surfaces, system type, fine
`line` separators and the same trailing `MarkSlot` glyphs. It is 400pt wide, grows with
its content up to 640pt, and fits shorter screens by scrolling the content between its
pinned header and footer. Reduce Transparency uses an opaque `sidebar` ground.

- **Header:** one 24pt brand duck and Squeak wordmark, compact actions, connection text,
  then flat Chats / Usage / Controls navigation with a single selected underline.
- **Chats:** quiet awake and usage links above one activity-ordered list (pins first).
  Rows show the chat title, `pond · branch · agent`, and one preview line when available.
  Only hover and an expanded answer gain a fill. Waiting questions disclose their choices
  in place when clicked; expanding never sends. The explicit option button sends its letter.
  Questions without quick choices open their chat. Pointer hover holds the existing row order.
- **Usage and Controls:** the same frame and theme; usage stays monochrome, settings
  remain grouped. Their fetching, delivery and system-control behavior stays shared with
  the main app.
- **Footer:** Open Squeak and Quick message stay visible on all three tabs. Quick message
  shows its active global shortcut (double-tap Control by default, ⌃⇧ Space while Input
  Monitoring is unavailable), or no hint when disabled. It adds no local binding; ⌘K
  remains the command palette shortcut.
  New chat (⌘N), search (⌘F on Chats), Settings (⌘,) and Escape retain keyboard access. In the new layout Esc steps back (section 8.12).
  Chat details and New chat use the same inset, surfaces and button styles.

### 8.12 New layout (owner-approved 2026-11-25; the only layout, the Classic layout setting was removed)

The window is redesigned from Squeak's own model: a Pond is a place, Ducks are teammates you see as faces, and what a Duck
produces sits beside its chat. It is the only layout: the classic layout and its setting were deleted (2026-12-04).
Approved mock: Option A, plus Option B's icon rail.

- **One bar, oval tabs.** The top bar is one view hosted above every page (`WorkbenchCentre`), so it never moves or rebuilds
  between the Dashboard, the Room, an item and a Duck. It holds, left to right: the Dashboard | Room switch (neither side
  selected inside a Duck or an item; picking one goes to that page), then the tabs filling the rest, fading at hidden edges
  with a "⋯" list on overflow; back and forward belong to the window's own unified toolbar. The Pond's icon and name are not in
  the bar (2026-11-26): the Dashboard's header carries them. The Room and items keep the Pond's ⋯ at the bar's end; the
  Dashboard's ⋯ is in its header. The two-finger swipe still works.
  Every tab is a low oval (38pt, width capped at 220, one line per row, never wrapping; text may shorten and the full text
  is the tooltip). The selected tab is raised: `surface-raised` fill and a `lineStrong` border, no shadow (§5). Others sit
  on `surface` with a `line` border.
  - **Duck tab, two lines** (`PondStripTab`, `PondTabStatus`). The Duck's thread duck in its colour, then line 1, the
    chat's title (what the Duck is used for; the Duck's name when the host sends no title), and line 2 at 11pt `muted`:
    the glyph and the status. The working glyph is animated only while working; the amber triangle shows when it needs you;
    idle shows no icon. Status comes from the host's roster: "Working · editing auth.ts" (the open Duck's current step) or
    "Working · 3 of 5" or "Working", "Needs you", "Idle · 4m", "Closed". It is prefixed by the Duck's name while the Duck
    wears one: "Pip · Working · editing auth.ts". Names are masks worn while open (the host sends no name for a
    Closed Duck), so a Closed Duck's tab shows its title and "Closed".
  - **Item pins** (file, diff, review-all, artifact, notebook, tool, Duck chat; section "Pins") use the same oval with an icon and name; diff and review
    tabs carry a dot in their Duck's colour; a quiet blue dot marks "updated".
  - **Order.** Open Ducks always have a tab, first, never closable. A Closed Duck opened from the roster or search
    appears after them while its chat shows and closes (to the Room) with the hover close control; closing never opens or closes the
    Duck. Items follow. An item opened from the Dashboard, the Room or a Duck goes first among the items, right after the
    Duck tabs; one opened from an item tab goes right after that tab.
- **Zoom (the card grown).** A Duck's chat is a tab only when pinned (a pin hosts the same view full height, see Pins): by default it is the work
  card grown in place in its Pond's Room, from a card or as a bare session. It is ONE view, `DuckChatCard`; `RoomZoomLayer` only
  wraps it. The surface is the card's own (`surface-raised`, `radius-card`, 1pt `line` border); it is the Room column (780pt plus
  the side inset, `.roomColumn`, centred) with the Room dimmed behind (the Room at 22%, a click on the dim collapses). The header,
  transcript and composer share one edge inset (`RoomZoomMetrics.edgeInset`, 16pt); nothing in it has a different background.
  Motion: the card's frame grows into the layer (one matched geometry); the content keeps its final size and is revealed by the
  growing frame, never resized mid-animation; Esc, ⤡ and a pinch out shrink it back onto the card. The layer grows first, the chat
  loads on the next turn.
- **Zoom header.** The card's header, grown (`DuckChatHeader`; what shows is `ZoomHeaderPlan`): the Duck's avatar (28pt), the task's
  title (the chat's title for a bare-session zoom; 14pt medium) over the subline "Sibhi asked Roti · 7 steps · anyone in
  heresay can steer" (12pt `muted`; a part that is not known is dropped, the Duck's name is always there; no "Pond" word, no
  "Room" back button). At the right: ONE quiet cluster (the Git cluster for a Squeak chat with code, the rules shield only when the
  chat has rules, the context meter only once it is a warning from 80%, then ⋯), then the status word with the card's timer (the
  pixel glyph animates only while the Duck works; idle shows no icon), then the collapse ⤡ (= Esc; absent when the card is full
  height). The ⋯ menu holds: a "Context 26% used" line, one "Show changes in <Stream>" row per Stream, Model (and thinking),
  Approvals (Ask, Accept edits, Plan, Skip approvals), Copy branch name, Reveal folder, Share this duck's chat… when allowed, Open
  in, Open as tab (only when the caller offers it), Close or Bring back, Delete Duck…. Close dismisses the surface first, then
  rests the Duck. There is never a second bar. A remote Pond keeps no Streams and no Git.
- **Zoom composer.** The chat's composer card, but its words say who they go to (`ZoomComposerPlan`, Core): placeholder "Steer
  Roti, or ask a question"; under the field ONE hint row: the chip "To Roti · steering" (warm "To Roti · answering" with an
  `Answers “<question>”` line while a question or approval is open), the audience note "Anyone in <pond> can steer. Sending as
  <you>.", then at the right "Esc back to the Room" (absent when full height; there is no ⌘L hint) and the send arrow. The chip
  always names the Duck (card's Duck, else the roster, else "the Duck"), never the chat or task title. While answering, the chip row moves ABOVE the field
  (`ZoomComposerPlan.targetPosition == .above`, drawn as the card's top band with a hairline under it: chip, then the `Answers “…”`
  line); steering and Room posts keep it under the field. (Still 05's "Send to Room instead" is not built: that action does not exist.)
  The open question itself is the Room card's own form: the question text, its options as `WorkButtonStyle` pills in a flow (the
  recommended one primary), "Or reply in your own words", and a quiet "1 of 3" while a multi-question ask steps. A pill answers through
  the same path as before (`nativeAnswer`); 1-9 and 0 still answer from the keyboard. The numbered list and the dock's "Next request"
  jump are not drawn in the zoom while a question is open. A Member's zoom has no question card (read-only), so no pills there. No mic, attach, @ or /
  buttons in the zoom: paste or drop attaches, typing @ or / opens the pickers, ⇧⌘D dictates. The model picker and the mode
  chip are not in the composer (they are in ⋯); a quiet line "Approvals are skipped: Roti runs commands and edits without
  asking" shows only while Skip approvals is on; ⇧⇥ still cycles the mode. The mode is injected by the caller
  (`ZoomComposerMode`): the owner's live zoom steers; a Member's zoom posts into the Room as "To Room · @Bean" with an "As of
  9:34" note when the mirror is stale. Other chat surfaces keep the old composer.
- **Stage.** Big work (a canvas, image, PDF or document; a Duck's changes; a file; an expanded rail tool) opens in FULL VIEW,
  and the Duck stays present as a floating prompt bar. A plain click opens the Stage, never a tab (a tab is an explicit "Open as
  tab" pin). The state is `StageState` (Core): one work at a time per Pond, the last work of each kind remembered so a right
  toolbar icon (Changes, Files, Canvas, Memory, Terminal) switches kind inside the Stage; every way in is a row of
  `StageRouting` (Core). Opening animates first (the layer grows from the centre: a fade with a scale from 0.96, opacity only under
  Reduce Motion) and loads the work on the next turn of the run loop; `stage.open` runs from the open request to the work's first frame.
  - **Layout.** The work fills the window except the sidebar and the right icon toolbar, drawn by today's viewers (no item composer:
    the bar is the composer). A 44pt header: a `← Esc` button, then the breadcrumb `Pond / Duck / item` (`StageBreadcrumb`: the Duck's
    28pt avatar shrinks to 20, the item is semibold ink, the rest muted), and at the right the Duck's short status ("Bean ready", "Bean working", "Bean needs you",
    "Bean finished": `StageBarPlan.headerLine`) and the quiet hint "chat" after a `⌘↑` keycap (the same mono 11pt keycap as the `Esc` button,
    `StageKeycap`). A 1pt line under it.
  - **Prompt bar.** ONLY over an artifact (`StagePromptBarPlan.shows`, one table: Changes, Files, Memory, Terminal and every other tool
    show none). Floating, centred, 720pt wide, 24pt above the bottom edge, the card surface (surface raised, radius 12, 1pt line, a soft
    float shadow). The prompt box IS the Room's composer (`RoomComposer`, the same card: attach, @, "Room · everyone", dictate, Send)
    with a quiet "About <artifact>" line above the field. What the person types POSTS TO THE ROOM with the open artifact attached as
    context (`context: {kind: "artifact", path, title}` on `POST /native/projects/:id/room`, kept on the post, read by the Room's router
    and handed to whichever Duck takes it: `StageArtifactComposer`). The Room's router decides which Duck picks it up; the Mac never
    chooses one, so there is no "To <Duck> · steering" chip. Only when the open work has its own Duck does the card carry, above the
    composer and under a grab capsule: that Duck's moment (amber edge), its avatar, "Name · live line" (the pixel glyph only while it
    works; the line is `now: <step>` while working, "ready", "waiting for you", "waiting for your OK", "PR #214 is ready", or the card's
    outcome once settled), the "Chat" button with its `⌘↑` keycap (`StageKeycap`), and its last reply in one line. Dragging that top area
    with a pointer past 12% of the Stage's height opens the drawer; shorter springs back. No touch hints ("swipe up") anywhere on the Mac.
  - **Drawer.** A click on "Chat ⌘↑" or ⌘↑ lifts the Duck's REAL chat (`DuckChatCard`, full height, the same chat claim as the zoom) to
    45% of the Stage's height, replacing the bar; the work steps back to fit above it (a smaller frame, never a scaled picture). ⌘↓, a drag down
    or the "Collapse ⌘↓" button closes it. Work with no prompt bar has no drawer (switching to it folds it away).
  - **Moments.** Question chips, Allow once / Deny and Ship it / Ask for changes / Open PR sit on the bar and are pressed through the
    Room card's own path (`WorkCardPress`), so the decider stamp is identical. Ask for changes opens the card's words field.
  - **Esc.** The drawer closes first; then the Stage closes and the origin comes back (`StageEscape`): the Room, the Dashboard, the
    chat page, or, from a zoom, the same Duck zooms again.
  - **Figcraft.** When `/state.figcraft` has a render of the open design file, the Stage shows that picture with a "Live from
    Figcraft" pill and an "Open in Figcraft ↗" button (`open -a <app> <file>`); the picture is replaced in place when the Duck's next
    step finishes. The picture sits on a dotted ground (the ink at 10%, a dot every 22pt) with "Fit 62%" at the bottom right
    (`StageZoom`: Fit follows the window, the percent is the scale; pinch and ⌘+ ⌘− walk the Canvas viewer's zoom steps), the pill
    "Rendered by Figcraft, driven by <Duck> over MCP" beside "Open in Figcraft" (the Duck's name only when the render's session is
    the Stage's Duck), and "<Duck> is editing" on the canvas while that Duck's running step is a Figcraft tool (a pill with the pixel
    glyph; the daemon names no frame, so there is no cursor or dashed outline). A result moment carries "128 passed" at the right of
    its button row when the card's result has a test count. Without a render the normal artifact viewer draws the file.
- **Pins (tabs are opt-in; ADR 0014).** The Room and the Stage are the default; a tab exists only because the person pinned
  something. A plain click zooms a Duck or opens the Stage; "Open as tab" (a context menu on the item, the ⋯ in the zoom header and
  in the Stage header) or a ⌘-click on the item, Duck, card or toolbar icon pins it. Anything can be pinned: a Duck's chat,
  Terminal, Memory, a Canvas or artifact, a diff, a file. The strip shows only pins and draws NOTHING when there are none (no
  empty row, no placeholder); it is the same low oval tab, with the Duck's colour dot on a Duck pin. A pinned Duck chat is the
  zoom's `DuckChatCard` full height (the Room's column, the same header, transcript and composer), never the old chat page or
  Duck subheader. A new pin goes first among the pins, or right after the current one. ⌃Tab and ⇧⌃Tab cycle the pins only, ⌘W
  closes the current pin and the page underneath resumes, and pins are saved per Pond (by project id) and restored on launch.
  Pinning never changes a Duck's Open or Closed state.
- **Room = home, no side panel.** The Room has no right panel and no inspector toggle, and neither has the Dashboard: the people and
  Tasks are in the Dashboard's header and Needs you. Instead the Dashboard, the Room and every Duck carry the same slim icon rail (`RailTool`): Changes, Files, Canvas,
  Tasks (when its list ships, #88; the rail already has room for six), Notebook and Terminal. Changes, Files and Canvas
  open a one-shot popover list anchored to the icon: no pin; picking a row opens a tab and closes the list; Esc or a click
  away closes it too. Changes: on the Dashboard and in the Room every Duck's changed files grouped by Duck and branch (the
  host's `/native/projects/<id>/changes`), then Main; in a Duck, that Duck's only; each Duck has a "Review all from <Duck>"
  row. Canvas: the whole Pond, the current Duck's first. Files: search, Recent (opened or shown by Ducks), then the tree
  of the Pond's folder (a Duck's Stream in a Duck). The Notebook opens as a tab. Terminal is a popout like the rest (600 × 360, one pane, no preview split) with Expand to a
  Pond tab; there is no side pane. Its shells belong to the app, not the popout: closing the popout (Esc, a click outside, the
  icon, ⌘J) or the expanded tab leaves them running, and reopening or Expand shows the same session; only closing a shell
  itself ends it. The rail is on all three pages so the width never changes between them.
  The classic layout keeps its Room column.
- **One header for both pages.** The one top bar (tile, name, Dashboard | Room switch, strip, menu) sits
  above the two pages as one view; only the content below them slides or crossfades, at `motion-standard`
  (`PondPageChrome`). The header has the same height and the switch the same place on both pages; the Room keeps its scroll
  position and loaded feed across switches. The swipe follows the fingers and settles on the same curve.
- **Esc steps back one level** (`EscapeRule`): anything that owns Esc first (popover, menu, @ or / list, sheet, inline
  editor), then the Stage (its drawer, then the Stage, back to where it was opened from), then a pinned item or expanded
  tool (back to the page underneath), then a Duck's chat goes to the Pond's Room, then the Room to the Dashboard. Only when
  there is nothing left to close does Esc leave full screen (`EscapeStep.leaveFullScreen`); an Esc that closes something never
  does. Ctrl-Cmd-F and the green button still toggle it. Esc is not bound to stopping a turn or clearing the composer, and a
  draft is kept per Duck, so nothing is lost on the way.
- **Expanded-view headers (Stage work, toolbar popouts).** One visible "Open as tab" icon sits next to the ellipsis menu
  (`OpenAsTabButton`, rule `ExpandedHeaderPlan`), hidden when the view already is a tab; the menu keeps its entry. The
  breadcrumb names the Duck only for a Duck's own work (its Changes, a file under its Stream): Memory, Terminal, Tasks, People,
  Canvas and the Pond's files read "Pond / item" (`StageBreadcrumb`, `StageWork.scope`). Every expanded view wears the Room's
  top gradient (`pondWashTop`, the same `DuckPondGradient`).
- **For you (Dashboard card retired 2026-11-26).** The Dashboard no longer has a For-you card; what waits on the person is its
  Needs you block (below). The sidebar's yellow Pond badge is still `PondForYou`'s count, and Duck rows everywhere are labelled by
  the Duck's name, the chat title only as secondary text; the Room's header counts open Ducks only. The grey count beside a
  Pond name is not shown in the new layout.
- **The Dashboard (2026-11-26; mocks in `docs/mocks/2026-11-26/pond-dashboard/`).** One page, the same for every role, drawn for the
  role (`PondDashboardHeader`, SqueakMacCore). *Header:* the Pond's tile and name, one state line ("Only on this Mac", "On your
  devices · Live", "Shared with 3 people · Live", "Sibhi's Pond · Member · Live", "Owner's Mac offline"), and under the name the
  **where-it-lives chip**: for the Owner a menu (the chip's words, a small chevron; a `Menu`, never a custom popover) of three rows,
  "Only on this Mac", "On my devices" and "Shared with people…", a checkmark on the current one (`PondPlacement`, SqueakMacCore).
  Chip words: "Only on this Mac", "On your devices", "Shared with N people". On my devices is closed while signed out ("Sign in to
  open this Pond on your other devices"); from Shared both ways back are closed ("Remove everyone first"); Shared with people… opens
  the Invite sheet; going back from On your devices asks "Take <name> off your other devices? It stays on this Mac." first. While a
  change runs the chip says so in place ("Putting it on your devices…"), a refusal or failure sits beside it with Try again. A Member
  or Viewer sees the same chip as plain words. Then the small avatars (you first, a pending invite an
  outlined avatar; a click opens the people), and the buttons the role may press: **Start a duck** (primary; a Member's asks the
  Owner; a Viewer's is drawn closed, a lock and no fill, with the one line "You can view this Pond. Ask Sibhi to make you a
  Member." under the header), **Invite** and, for a folder Pond the Owner holds, **Put on GitHub** (gone once it is a Git Pond);
  then ⋯: Pond settings, Notebook, Rename, Leave or Delete. *Body*, each block only when it has something: **Needs you** (a Duck's
  question, approval or failure, a Member's Task waiting for approval, people asking to join; an amber triangle and a 3pt
  `warning` edge only on what needs a decision), **Ducks** (the one list: working first with the animated glyph, the rest most
  recent first, idle shows no icon, waiting shows the triangle; Closed folded at the end), **Latest in the Room** (the last three
  lines, with Open the Room). A new Pond has only the empty Ducks block: the brand duck and one sentence, no buttons (the header
  has them). There are no count tiles, Next-steps card, For-you card, People or Tasks cards, Notebook row, Canvases or Ripples:
  their contents live in Needs you, the avatars, the Room, the rail and ⋯. An action that has not finished says so where it was
  asked ("Putting on GitHub…") and a failure stays there with a sentence and Try again.
- **The Room is flat rows (Slack or Cliq style; owner-approved 2026-11-25, mock-up direction B).** No bubbles, no box around
  text. A row is a 36pt avatar column, a 12pt gap and the text column. The first row of a group has the avatar, the name in
  bold 14.5pt `ink` (a Duck's agent as a small `subtle` tag after it) and the time in `subtle` 12pt; the other rows of the
  run show only their text, with their time at the row's right edge on hover (the first row's time sits beside the name, always). Consecutive messages from one sender within five
  minutes are one group. Rows are 2pt apart, groups 10pt (plus 6pt of row padding) apart. Hovering a row fills it with
  `selected` (radius 8); layout never changes with hover. A floating pill over the row's top-right corner (6pt above its top edge, an overlay: it never moves a row) offers Reply (not on your
  own), Make task (only where a Task can be made), Copy, then a ⋯ menu (Open <Duck>): `surface-raised`, `line-strong` border, radius 9, 12pt medium
  labels with an SF Symbol, a soft shadow. With replies and reactions on (spec 19.5) the pill is Reply (opens the thread; your
  own too), React, Make task, Copy. Under a message: reaction chips (24pt high, capsule, `selected` fill, `line` border, 14pt
  emoji and a 12pt count; yours in `info`) and a quiet "3 replies \u00B7 Upma, Asha" line (12pt, count in `info` semibold, a
  message-square glyph, a `line` border on hover) that opens the thread in a side panel on the right (the mock's `.side`:
  380pt, 320 at least, a 1pt `line` edge, a 48pt header with "Thread" and a close button, the first post, a "4 replies"
  divider, the replies as ordinary rows, a "Reply in thread" box); in a narrow window it overlays the feed's right edge
  instead of narrowing it below 420pt. Your own messages look like everyone's and carry only a 2pt line at the left edge in
  the Pond's colour (and "you" as the tag); "Sending\u2026", then nothing, or "Not sent" with Retry, sits small under the text.
  The text is Markdown at the chat's reading size (14/22) with lists, code blocks and quotes laid out by the chat's own
  reader, in full and selectable. Only an unusually long message (more than 12 lines, estimated from the text so a row never
  changes height after it is drawn) is cut after 12 lines, with "Open in <name>'s chat" under it. A Duck-to-Duck hand-off is a
  row whose name line reads "Ivy \u2192 Kit" (each name opens its Duck), its text `muted`. A Task is one inline card in the text
  column (`surface-raised`, radius 12, 16 by 14 padding): state first (the working glyph animates only while the Duck works;
  a check when done; an amber triangle and a 3pt `warning` edge when it needs the owner or is blocked), the owner Duck, the
  time, the title in semibold 14.5pt, the summary when done, then Open (to the Duck's chat at the turn the Task began in) and
  Drop. A Duck's question is the same kind of card with the amber triangle, "<Duck> needs your answer", the 3pt edge, lettered
  options and a field. A message the host wrote itself because the Duck did not post shows "\u00B7 written by Squeak" after
  its time, in `subtle` 12pt. The unread divider is one line, a 45% `duck` hairline with "3 new" in `duck` 12pt semibold, drawn
  once before the first thing from someone else that arrived since the Room was last read, and held for the whole visit.
  A day divider reads "Today", "Yesterday", then the weekday and date ("Tuesday 25 Nov", the year only outside this one). Attachments are
  chips, 44pt high and 260 wide, `surface` with a `line` border and radius 8: a 32pt thumbnail (radius 6; a picture's preview, or the
  file's type icon), the name in 13pt medium and the size in 12pt `subtle`; the height never changes when a preview arrives. ⌘F opens a
  search bar over the top of the Room (`surface-raised`, `line-strong` border, radius 8, 30pt high, 13pt field): "2 of 5", previous and next,
  close; found rows take a soft `info` tint and the active one a stronger tint with an `info` outline; none found reads "No matches in
  the loaded Room" in `warning`.
  Every inline card is one width (560pt, `RoomRowPlan.cardWidth`) at one left inset (the text column); text in the Room is never below 12pt (SF Symbol glyphs aside), radii are the `radius-*` tokens, and no tint is hard-coded white. Day separators are a hairline either side of a `subtle` 12pt label. Moments ("took it", "finished", blocked) that remain
  are compact system lines, left aligned in the text column (the mock's `.sys .sl`: a Duck's 18pt mini avatar, `muted` 12pt, no name or time header; a Squeak trace of a Duck's direct-chat turn is one, with Details); a run of one Duck's moments folds into "Ruby 2 \u00B7 4 updates". Tapping a
  row, its avatar or its name opens that Duck's chat scrolled to the turn the message came from (a person's message: the
  Duck it went to). To answer a specific line, choose Reply to quote it above the Room draft, @mention the sender and focus the
  composer; Remove quote drops the excerpt. The feed is append-only and id-stable. The empty Room explains you can talk to
  everyone or @ a Duck. Pure parts are `RoomRowPlan`, `RoomUnread`, `ChatTurnJump`, `RoomMoment`.
- **Finished work reads like chat, not a log (owner, 2026-12-05).** Settled work is a Duck message; live work is a card.
  A **settled** work card (`card.settled`: an outcome and nothing left to decide) is drawn in the channel's own message row:
  the Duck's avatar, its name and the time it ended, the body in 14pt `ink` (the daemon's `outcomeText`, the first sentence of
  the result, at most three lines; the card's title when it sent none), and under it one quiet chip row in 12pt `subtle`, such
  as "Done · PR #99 · 12 steps". Only stats that are known appear: a PR number, a release, steps above zero, a duration above
  zero ("0 steps", "Done in 0:00" and "Pip asked Pip" are never drawn). Consecutive settled cards of one Duck group under one
  header by the chat's own rule (one sender, five minutes: `RoomRowPlan.continuesGroup`; the rest of the run shows its text with
  the time in the gutter on hover), never a second rule. A click on the message zooms into the Duck's chat as the card does; hover
  shows the normal message pill (Copy, and ⋯ Open <Duck>). **Live** cards (working, waiting, asking) keep the card shape
  unchanged. A card that settles turns into a message in place under the same row id (the feed stays append-only and id-stable).
  Pure parts are `RoomDoneRow` and `RoomWorkMessages.group`; the daemon decides the words (`outcomeView`, `outcomeText`, `durationMs`).
- **Room cards: one card per Task, changing in place (owner-approved mock `room-cards`, 2026-12-07; it supersedes the "no bubbles"
  and the settled-message lines above where they differ).** The Room's rows use a 28pt avatar and a 12pt gap (text at 40). A live Task
  is one card (`surface-raised`, radius 12, 12 by 16 padding, 1pt `line`): the Duck's avatar, the title in 15pt semibold, "<person>
  asked <Duck> \u00B7 New Duck" or "\u00B7 picked up \u00B7 last worked 3d ago" in 12pt `muted`, and at the right the pixel working glyph (only
  while it works) or the amber triangle (needs you) with the elapsed clock. Working adds "now: reading `lib/fees.ts`" and the Ducklings
  line ("4 ducklings \u00B7 auth \u2713 \u00B7 fees \u2713 \u00B7 messaging \u00B7 tests", "2 of 4 done"; the same line sits in the Duck's thread
  panel). Needs you is the same card with a 3pt `warning` edge: "<Duck> asks", the question in 15pt, its options as 30pt pills (one
  `recommended`, outlined in the Duck's yellow), "Write a different answer" (a field opens in the card, "Back to options" returns) and "Open
  thread"; an approval shows the command, one line of why, "Allow once" (primary) and "Deny". Once answered the line reads `you chose
  "<option>"` and the edge goes. A finished Task is a done row: the outcome sentence, chips (Report, a file, the PR, "12 steps \u00B7 6m")
  and "Show more" for at most four bullets with "Full detail in the Report"; consecutive done rows of one Duck share one header. A Duck's
  plain message is a bubble (`surface`, `line` border, 4pt corner by the avatar, 14 elsewhere), three lines then "Show more". The hover
  pill is Reply, Open thread and \u22EF (the rest). The Room's own line is "<Pond> \u00B7 Room \u00B7 N Ducks" with "N working" and "N needs
  you" (the daemon's counts), and the composer says "Message the Room, or @<Duck> to start a Task". The thread panel continues the Room's
  Pond wash (`pondWashContinued`). Text in these cards is never below 12pt (the mock's 10.5 and 11 pt labels are 12). Pure parts:
  `WorkCardPresentation` (routing line, now, Ducklings, need), `RoomDoneRow`, `RoomCardsChrome`.
- **A Duck's avatar and name are one button** everywhere in the Room (message groups, a note's sender and its "\u2192 receiver", moment
  lines, Task owners, working rows): pointer hand, a ring on the avatar and an underline on the name on hover, "Open <name>'s
  chat", through the one open-Duck action (a closed Duck opens and stays closed). A person's avatar opens the Duck their message went to.
- **Duck view = chat + slim icon rail + work pane (stage 2, built).** A 52pt rail at the right edge of the chat holds
  Changes, Files, Canvas and Terminal icons (SF Symbols; selected: `selected` fill and a 3pt duck-yellow bar at its left
  edge; a duck-yellow count badge on Changes with the changed-file count, "99+" past 99). Clicking an icon opens the work
  pane beside the chat (inside the Duck view, 420pt by default, 300 to 720, resizable); clicking the same icon closes it.
  The pane header carries the Duck's name, a pin and a close control, then the existing view the rail chose (the rail is the
  only switcher; the header has no picker), hosted as it is: the changed-files list with the diff review, the Files browser with
  the file viewer, the Pond's artifacts (canvases among them) with their viewer and editor, and the Duck's shell (shell chips and "New shell"
  appear with a second shell). A viewer inside the pane has a slim back row to its list. The pin keeps the pane open when
  you switch Ducks (it shows that Duck's last view); unpinned, it closes on a switch. The pane remembers its last view and
  its width per Duck. It opens only when something is opened (a rail icon, a file, diff or artifact a Duck shows, a clicked
  path, the Code and Terminal shortcuts), never because data changed. There is no bottom dock or drawer and no right
  inspector in a Duck view; the Terminal lives in the pane. The pane slides in at `motion-standard` (ease-out) while the
  chat takes its final width at once, so the chat reflows once with no travel. Decisions (which view, open, close, pin,
  per-Duck memory and width) are `WorkPane` in SqueakMacCore; the views only draw them.
- **Composer and messages (stage 3; the unified card since 2026-11-26, owner's pick of Direction A).** The composer (the
  chat's, the Room's and New duck's: `ChatComposerBox`, `RoomComposer`, `NewThreadComposer`, all on `ComposerCard`) is one
  `surface` card, `radius-panel`, in three bands. At the top edge a 34pt status line, only while ducklings run or recently
  finished (`DucklingStatusLine`): the duckling mark, the ready line or "2 ducklings working", as many whole chips as fit
  (titles cut at a word, never by the edge) and "+N" for the rest (a menu), and the quiet Stop while Claude's turn waits on
  one. Then the text at 14/22, growing a line at a time to eight lines and then scrolling inside, its cut lines faded
  (`ComposerDesign`). At the bottom one fixed 36pt toolbar, pinned so no icon moves: attach, `@`, `/`, a divider, the model
  and effort picker and the mode chip (the word always, Skip approvals included, both 28pt) at the left; the context ring,
  dictate and Send at the right. Send is a 32pt round disc, `duck` fill with an `ink` arrow (12.9:1); while the agent works
  and words are typed "Steers now · ⌘↩ to queue" sits beside it and it keeps its queue / steer menu (↵ and ⌘↵); Stop keeps
  its square glyph and meaning. The Room keeps only what has a flow there: attach, `@`, who it goes to ("Room · everyone"
  or the duck or person, in the model's place), dictate and Send. New duck's toolbar holds its agent, preset and Options,
  then "↩ starts" and Start. A pasted, dropped or picked picture goes in where the caret is, as an inline chip (a 16pt
  thumbnail and the name on a `selected` pill, radius 6, 22pt): one character to the caret and Backspace, copied and pasted
  as its token, a click opens it in Squeak's viewer as a Pond tab (a PDF or document too), ✕ on hover removes it. The stored text keeps Conductor's token at that
  place; a sent message draws the same chips where they were typed, and the host sends the picture itself after its token
  (Claude: an image block; Codex: `localImage`). Drafts, ⌘L, ⇧⌘D and the pickers are unchanged. A message's footer is not drawn: time, duration,
  Copy and "…" are one small raised bar (`MessageActionBar`) that floats over the message's top trailing corner while the
  pointer is over the message or a control of the bar has the keyboard (`MessageActionBarState` in SqueakMacCore). It is an
  overlay that only changes opacity, so a row never moves; it stays in the tree so Tab reaches Copy and VoiceOver reads it.
  Code blocks keep their own always-visible Copy. A user's message still shows its time and Retry as before.
- **Pond rows (sidebar).** A tile in the Pond's own colour carrying its initial, the name, a duck-yellow count badge for
  chats not opened yet (`PondRowMarks`), and the amber `triangle-alert` when something waits on you. No coloured state dots
  (section 3.3).
- **Colour.** The accent is the duck's yellow plus each Pond's own colour (section 3.5). State colours keep their meaning.
- **Stages.** 1: setting, Duck row, Pond panel, Pond rows (built). 2: icon rail and work pane (built). 3: composer and
  hover-only footer (built). The new layout becomes the default only after a debug-build pass by the owner.

#### The one popover style

Every popover, picker, menu and toolbar popout looks like the sidebar's "⋯" menu (Check for updates / Check automatically /
Settings…) and nothing else: the menu surface colour, a 1pt `line` border, a 10pt radius, **no arrow**, 34pt rows with a subtle
`selected` rounded rect under the pointer (6pt radius, 6pt inset), separators inset from both edges, regular 13pt text (14pt
semibold only for a popout's title), a trailing checkmark for the chosen row, `muted` 12pt detail text at the row's end. No lighter
grey bubble, no arrow, no small grey title, no bold large rows. One component draws it (`PopoverChrome`, `PopoverRow`,
`PopoverSeparator`, `SqueakPopover.swift`) and one presenter shows it: a borderless child panel placed by `PopoutPlacement`
(Core), the same one the menus use. The system popover cannot draw without an arrow, so it is not used anywhere
(`OnePopoverStyleTests` scans for it). New popovers use `.squeakPopover(...)`; toolbar tools use `.squeakPopout(...)`.

#### Toolbar popouts

The right icon toolbar's tools (Changes, Files, Canvas, Tasks, People, Memory, Terminal) each open one popout, in the one popover
style. It is anchored to its icon, opens leftward, is clamped to the window's visible frame (an 8pt margin; a short window
shrinks it and the content scrolls inside; with no room to the left it flips to the right), and its top aligns with the icon
unless that would leave the frame. Sizes: Changes and Files 420 x 560, Terminal 560 x 360, Canvas 460 x 520, Memory 440 x 520,
People 380 x 460, Tasks 380 x 480 (740 wide with a preview). Header (44pt): the tool's icon and name (14pt semibold), a short
count or status in `muted` ("42 files"), Expand (arrow up right) and a "⋯" menu with "Open as tab". Then the content, then a
footer only when the tool has actions. Same type, spacing and colours as the zoom and the Stage. Changes lists files with +N and
-M and a click opens the diff in the Stage; Files is the tree with search (typing keeps the tree: matching files with every folder above them open, a count line, Recent on top when not searching); Canvas a grid of thumbnails two or three across (a 4:3 picture, the name and its age under it, grouped by Duck) then the Shelf; a Canvas or Files row has "Open as tab" in its context menu and a command-click pins it; Tasks a list;
People a list with Invite; Memory the readable list; Terminal a live mini terminal.
Expand: Changes, Files and Canvas open the Stage; Terminal, Memory, Tasks and People open their full page. Command-click on a
toolbar icon pins the tool as a tab at once. Esc (not in the Terminal, which needs it) or a click outside closes the popout; one
popout at a time; opening one never takes the keyboard from the composer until you click in it. The count badge on an icon
(Changes) stays.

## 9. Voice and copy

### Vocabulary

Use these words, consistently, everywhere:

| Say                 | Means                                                                                                                                                               | Don't say                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| **agent**           | Claude, Codex or another model doing work                                                                                                                           | bot, AI, assistant                      |
| **duck**            | an agent teammate in a pond: one agent on one task, what the sidebar lists (a Conductor one is a chat). Was "thread"; code and wire keep `thread` | job, task, thread |
| **session**         | the same thing in logs and the daemon's own words; people see "duck"                                                                                               | job, task                               |
| **Pond**            | the container for ducks: every project is one, local until you invite someone                                                                                     | project (in the Mac app), room, channel |
| **Flock**           | a pond's members: people and their agents                                                                                                                           | users, team                             |
| **Egg**             | an idea or task in a pond not started yet; starting it hatches it into a duck (a name only; the control says "Start")                                             | draft, prompt                           |
| **Nest**            | the machine an agent runs on ("This Mac")                                                                                                                           | host, server                            |
| **Ripples**         | a pond's activity feed                                                                                                                                              | log, history                            |
| **Quack**           | a notification                                                                                                                                                      | alert, ping                             |
| **stream**          | a pond's own folder of work (a git worktree), always shown with its git branch beside it in mono (`hong-kong · rethink-presence`); "workspace" only for Conductor's | branch (for the folder), workspace      |
| **branch**          | the git branch a stream works on, only ever said as git's own word ("Start from another branch", "Open stream from branch…", target branch)                         | stream (when you mean the folder)       |
| **duckling**        | an agent's helper: a subagent it starts with the Agent tool for short internal work (Background shells stay "background tasks")                                     | subagent, worker, helper                |
| **Available**       | a duck in the pond's Ducks list (the default list shows only these); the opposite is **Closed**, a duck put away but findable by search, brought back with "Bring back" | open, active                         |
| **Closed**        | a duck that was closed: hidden from the default Ducks list, greyed in search results with a Bring back button                                                      | archived, inactive                      |
| **chat**            | a session that lives in Conductor                                                                                                                                   | conversation                            |
| **waiting for you** | blocked on an approval, a plan or an answer (tooltip, notification, search: "Waiting")                                                                              | needs you, action required              |
| **working**         | mid-turn right now                                                                                                                                                  | running, processing, busy               |
| **finished**        | turn ended and you have not opened it ("Finished, not opened yet", "Unread" in search)                                                                              | done, completed                         |
| **failed**          | the turn ended in an error                                                                                                                                          | error, crashed                          |

Lists show marks, not these words (the loader, an amber triangle, a question bubble, a red circle-x, a semibold title for unread; §8.1); the words are the tooltip and VoiceOver, and the one added sentence is "Waiting for background tasks". "Idle" is not shown. Examples: Telegram and notifications `🔴 orchard · irrigation — waiting for your approval`; `✅ squeak · session-hub — finished`.

**Stream** is what a person sees where the code says workspace: a branch's own folder (a git worktree). "Workspace" is never said in Squeak's own UI; it stays in code, in this glossary, and for Conductor's own workspaces, which keep their name. **A stream always shows its git branch beside it** (`hong-kong · rethink-presence`, in mono; sidebar tooltips read `<stream> · <branch>`); the git branch itself is still called "branch" ("Start from another branch", "Open stream from branch…", "target branch"). **Duckling** is an agent's helper wherever people read "subagent", "worker" or "agent helper" (Mac "What it's doing" and the background strip, the phone, Telegram and Cliq text); an agent is told to start a duckling for short internal work and another thread for long work. Code, routes, JSON fields and database columns keep workspace, session, subagent. The Mac sidebar's section is **Ponds**, the Create row opens **New pond** (a folder, a GitHub clone, an invite), the app menu's item **Open folder as pond…**. Playful words are names, never the only label: the Pond panel's controls say what they do ("Open in Code", "Answer"), and the Pond, Flock, Nest, Ripples and Quack only head sections or name things. "Needs you" heads the Pond panel's section; a single thread's state is still "waiting for you".

### Rules

- **Lead with the fact.** "orchard · irrigation is waiting for your approval" — not "Heads up!
  An agent is waiting for you."
- **Say it once, short.** Three lines on a card. One sentence in an empty
  state. Buttons are verbs: _Reply_, _View diff_, _Start Squeak_.
- **Quote the agent, don't paraphrase it.** Strip markdown; keep its words.
  Drop filler openers ("Done!", "Sure,", "Here's what I did").
- **Numbers over adjectives.** "39 files changed", "idle 16h", "ctx 62%".
- **Honest about uncertainty.** "I typed it into Conductor but couldn't
  confirm it was sent." Never "Something went wrong."
- **No exclamation marks, no emoji in prose.** Emoji are state glyphs in
  Telegram (§3.3) and nothing else.
- **The duck doesn't talk.** Copy is Squeak's voice, first person only where a
  sentence needs a subject ("I'll message you when it answers"). The duck is
  never quoted and has no catchphrases.

### Examples

| Situation  | Yes                                                                                              | No                                                           |
| ---------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| Blocked    | `🔴 orchard · irrigation — waiting for your approval`                                            | `⚠️ ACTION REQUIRED: Agent awaiting permission!`             |
| Finished   | `✅ squeak · session-hub — finished` / `Fixed the stale finish detection.` / `_3 files changed_` | `🎉 Great news! Your agent completed its task successfully!` |
| Reply sent | `Sent B to orchard · irrigation in Conductor.`                                                   | `Your response has been submitted.`                          |
| Failure    | `The reply did not go through: claude exited (1).`                                               | `Oops, something went wrong. Please try again.`              |

### Brand copy

Outside the product — the site, the App Store, announcements, bios — the same
voice holds: calm, clear, lightly witty, useful. Charm lives in the mascot;
the words stay plain. Say what Squeak does for the reader, in their words.
One duck joke at most, and never in a headline. Platforms keep their own
capitalisation: Mac, iPhone, Telegram, Cliq.

| Kind         | Yes                                                                                                       | No                                                     |
| ------------ | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Tagline      | Your agents. In view.                                                                                     | The ultimate AI agent command center!                  |
| Description  | An attention inbox for the coding agents you already use.                                                 | Revolutionary AI-powered productivity for developers.  |
| Announcement | Squeak tells you which coding agent needs you, and carries your answer back. On Mac, iPhone and Telegram. | Squeak is here to supercharge your workflow!!          |
| Bio          | Squeak. A pager for your coding agents.                                                                   | Quack quack! The quackiest way to herd your AI agents. |

---

## 10. Accessibility

- **Contrast:** every text/background pair in §3.4 meets WCAG AA; keep it that
  way when adding colours, and measure, don't eyeball.
- **Never colour alone.** Each mark has a distinct shape or motion, and its words in the tooltip and VoiceOver. With
  red/green colour blindness, "waiting for you" and "working" differ by shape
  and motion (a triangle or bubble vs the stepping loader), and failed is a circle-x, not a red triangle, by the tooltip and VoiceOver words, and
  waiting also raises the badge.
- **Targets:** 44×44pt minimum on mobile; 24×24px minimum on desktop.
- **Reduced motion** is fully supported (§7).
- **Screen readers:** every row reads as "orchard, irrigation-pull-to-refresh,
  Claude, working, 2 minutes ago". The duck is decorative (`aria-hidden`); its
  mood is announced as text ("3 agents working, 1 waiting for you").
- **Dynamic type** on mobile up to 200% without truncating the state word.
- **Keyboard:** the desktop app is fully usable without a mouse; the duck's
  two global shortcuts (peek, show/hide) stay separate (see `CLAUDE.md`).

---

## 11. Design tokens

Canonical values, for every surface to import instead of copying. The
desktop app and the Electron duck consume the CSS; the mobile app consumes the
JSON. Brand-material tokens (Paper, Slate, the brand type scale, logo
geometry) are separate, in `brand/tokens/squeak-brand.{css,json,ase}`.

```css
:root {
  /* brand */
  --sq-duck: #ffda1a;
  --sq-duck-wing: #ffc812;
  --sq-beak: #ff972e;
  --sq-duck-outline: #18191b;
  --sq-duck-text: #8a5a00;

  /* neutrals — dark (default) */
  --sq-bg: #09090b;
  --sq-sidebar: #0e0e11;
  --sq-surface: #18181b;
  --sq-surface-raised: #27272a;
  --sq-panel-translucent: rgba(24, 24, 27, 0.92);
  --sq-panel-glass: rgba(24, 24, 27, 0.4);
  --sq-line: rgba(255, 255, 255, 0.08);
  --sq-line-strong: rgba(255, 255, 255, 0.14);
  --sq-ink: #f4f4f5;
  --sq-muted: #a1a1aa;
  --sq-subtle: #71717a;
  /* Squeak for Mac overrides the neutrals with the warm scale of §3.2: bg #1a1514, sidebar/surface #24211e, raised #2b2825,
     selected #34312f, ink #f2eeea, muted #aaa39d, subtle #8a837d (light: #f7f5f3 / #efece9 / #fff / #e4e0dc /
     #1f1a17 / #5a534e / #6e6761) */

  /* state — dark */
  --sq-negative: #f87171; /* was --sq-needs-you */
  --sq-warning: #e0a030; /* glyph stroke and card edge only (§3.1) */
  --sq-working: #22c55e; /* diffs only */
  --sq-done: #38bdf8;
  --sq-idle: #71717a;
  --sq-offline: #52525b;

  /* terminal panel (Mac, §8.10) — dark; ground is --sq-bg */
  --sq-terminal-fg: #e7e2dd; /* 14.1:1 */
  --sq-terminal-cursor: #e7e2dd;
  --sq-terminal-selection: #4a4643;
  --sq-terminal-black: #3a3735; /* a ground for TUIs, 1.5:1 on bg */
  --sq-terminal-red: #f87171;
  --sq-terminal-green: #4ade80;
  --sq-terminal-yellow: #e0b84a;
  --sq-terminal-blue: #6fa8f5;
  --sq-terminal-magenta: #d08af0;
  --sq-terminal-cyan: #4fcfe0;
  --sq-terminal-white: #c9c3bd;
  --sq-terminal-bright-black: #8a8480; /* 4.9:1 */
  --sq-terminal-bright-red: #fca5a5;
  --sq-terminal-bright-green: #86efac;
  --sq-terminal-bright-yellow: #f2d27a;
  --sq-terminal-bright-blue: #9cc4fa;
  --sq-terminal-bright-magenta: #e3b0f7;
  --sq-terminal-bright-cyan: #8be3ee;
  --sq-terminal-bright-white: #f4f4f5;
  /* every colour but black is at least 4.5:1 on its ground (pinned by TerminalPanelTests) */

  /* type */
  --sq-font: -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif;
  --sq-font-mono: ui-monospace, "SF Mono", "JetBrains Mono", monospace;

  /* workbench layout (Mac, §8.10) */
  --sq-sidebar-width: 256px;
  --sq-inspector-width: 30%; /* of the room beside the sidebar until dragged; 280–560 */
  --sq-column-max: 880px;
  --sq-chat-row-height: 28px;
  --sq-mark-slot: 28px 16px;
  --sq-type-reading: 15px / 24px;
  --sq-type-footnote: 12px / 16px;
  --sq-user-bubble-radius: 16px; /* the bottom-trailing corner 6px */

  /* shape */
  --sq-radius-panel: 16px;
  --sq-radius-card: 12px;
  --sq-radius-control: 8px;
  --sq-radius-chip: 6px;
  --sq-shadow-float: 0 18px 50px rgba(0, 0, 0, 0.45);
  --sq-shadow-card: 0 1px 2px rgba(0, 0, 0, 0.3), 0 8px 24px rgba(0, 0, 0, 0.22);

  /* motion */
  --sq-motion-quick: 120ms ease-out;
  --sq-motion-standard: 200ms ease-out;
  --sq-motion-emphasis: 320ms cubic-bezier(0.2, 0.9, 0.3, 1.2);
}

@media (prefers-color-scheme: light) {
  :root {
    --sq-bg: #f4f4f5;
    --sq-sidebar: #ebebec;
    --sq-surface: #ffffff;
    --sq-surface-raised: #ffffff;
    --sq-panel-translucent: rgba(255, 255, 255, 0.88);
    --sq-panel-glass: rgba(255, 255, 255, 0.45);
    --sq-line: rgba(0, 0, 0, 0.08);
    --sq-line-strong: rgba(0, 0, 0, 0.16);
    --sq-ink: #18181b;
    --sq-muted: #52525b;
    --sq-subtle: #71717a;
    --sq-negative: #dc2626;
    --sq-warning: #a16207;
    --sq-working: #15803d;
    --sq-done: #0369a1;
    --sq-offline: #a1a1aa;

    /* terminal panel — light; ground is --sq-bg */
    --sq-terminal-fg: #2a2623;
    --sq-terminal-cursor: #2a2623;
    --sq-terminal-selection: #d4d4d8;
    --sq-terminal-black: #d4d4d8;
    --sq-terminal-red: #b91c1c;
    --sq-terminal-green: #15803d;
    --sq-terminal-yellow: #8a5a00;
    --sq-terminal-blue: #1d4ed8;
    --sq-terminal-magenta: #9333ea;
    --sq-terminal-cyan: #0e7490;
    --sq-terminal-white: #52525b;
    --sq-terminal-bright-black: #6b6560;
    --sq-terminal-bright-red: #a81818; /* brights are the bolder ink on a light ground */
    --sq-terminal-bright-green: #166534;
    --sq-terminal-bright-yellow: #7a4f00;
    --sq-terminal-bright-blue: #1e40af;
    --sq-terminal-bright-magenta: #7e22ce;
    --sq-terminal-bright-cyan: #155e75;
    --sq-terminal-bright-white: #18181b;
  }
}
```

```json
{
  "brand": {
    "duck": "#FFDA1A",
    "duckWing": "#FFC812",
    "beak": "#FF972E",
    "duckOutline": "#18191B",
    "duckText": "#8A5A00"
  },
  "dark": {
    "bg": "#09090B",
    "surface": "#18181B",
    "surfaceRaised": "#27272A",
    "line": "rgba(255,255,255,0.08)",
    "ink": "#F4F4F5",
    "muted": "#A1A1AA",
    "subtle": "#71717A",
    "needsYou": "#F87171",
    "working": "#22C55E",
    "done": "#38BDF8",
    "error": "#A78BFA",
    "idle": "#71717A",
    "offline": "#52525B"
  },
  "light": {
    "bg": "#F4F4F5",
    "surface": "#FFFFFF",
    "surfaceRaised": "#FFFFFF",
    "line": "rgba(0,0,0,0.08)",
    "ink": "#18181B",
    "muted": "#52525B",
    "subtle": "#71717A",
    "needsYou": "#DC2626",
    "working": "#15803D",
    "done": "#0369A1",
    "error": "#7C3AED",
    "idle": "#71717A",
    "offline": "#A1A1AA"
  },
  "workbench": { "sidebar": 248, "inspector": 320, "column": 880, "chatRow": 28, "markSlot": [28, 16] },
  "radius": { "panel": 16, "card": 12, "control": 8, "chip": 6 },
  "space": [2, 4, 8, 12, 16, 24, 32, 48],
  "type": {
    "display": [28, 34, 700],
    "title": [20, 26, 600],
    "heading": [15, 20, 600],
    "body": [13, 19, 400],
    "reading": [15, 24, 400],
    "footnote": [12, 16, 400],
    "bodyMobile": [16, 22, 400],
    "label": [13, 18, 550],
    "meta": [11, 15, 400],
    "code": [12, 18, 400]
  },
  "motion": { "quick": 120, "standard": 200, "emphasis": 320, "spinWorking": 900, "pulseNeedsYou": 1000 }
}
```

---

## 12. Changes from what ships today

This guide deliberately changed a few things in the duck and cards. All of
them are applied (step 3): the duck's panel reads `tokens.css`, and the
Telegram glyphs follow §3.3.

| Where                      | Today                    | This guide               | Why                                                                                                                      |
| -------------------------- | ------------------------ | ------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `duck.css` `--duck`        | `#ffd23f`                | `#FCD02C`                | Match the sprite's actual yellow                                                                                         |
| `duck.css` `--beak`        | `#f97316`                | `#FC8830`                | Match the sprite                                                                                                         |
| Error mark                 | `#f59e0b` amber dot      | `circle-x` in `negative` | Amber is duck-family; since 2026-11-09 amber is `warning`, a thin glyph for approvals and plans only, and failure is red |
| Needs-you dot              | `#ef4444`                | `#F87171` (dark)         | Higher contrast on the dark panel (6.40 vs 4.71)                                                                         |
| Telegram "needs an answer" | 🟡                       | 🔴                       | Both blocked states are "needs you"; yellow is the duck's                                                                |
| Telegram error             | ❗                       | 🟣                       | Matches the violet error colour                                                                                          |
| Panel text colours         | hard-coded in `duck.css` | `--sq-*` tokens          | One source for every surface                                                                                             |

**Brand Edition 01 (version 2).** Adopting the brand kit changes these. They
are written into §3.1 and §11 but **not yet applied in code**:

| Where                                                                                                                   | Today                                    | Now                                   | Why                                                              |
| ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ------------------------------------- | ---------------------------------------------------------------- |
| `--sq-duck` (the old Electron `tokens.css`, `Theme.swift` in `ios/` and `macos/`, `macos/scripts/dmg-background.swift`) | `#FCD02C`                                | `#FFDA1A`                             | The approved logo's yellow                                       |
| `--sq-duck-wing`                                                                                                        | `#FCC010`                                | `#FFC812`                             | The logo's wing shade                                            |
| `--sq-beak`                                                                                                             | `#FC8830`                                | `#FF972E`                             | Bill Orange                                                      |
| `--sq-duck-outline`                                                                                                     | `#3C1804` brown                          | `#18191B` Ink                         | The logo's contour is Ink                                        |
| Mood sprites (`brand/mood-sprites/duck-*.png`, the iPhone's `Media.xcassets`)                                           | The older round-eyed duck, brown outline | Redraw from the approved duck, in Ink | One duck everywhere; the sleepy eye is the logo's own expression |
| Menu-bar mark                                                                                                           | Generated from the old sprite            | Regenerate from the new artwork       | `make-tray-icon.py` follows the sprite                           |

---

## 13. Roadmap — where this guide is heading

Step by step, each step shippable on its own:

1. **Brand & design guidelines** — this document. ✅
2. **Squeak for Mac.** ✅ A native SwiftUI `.app` (`macos/`, `/Applications`) with a
   menu-bar presence, a main window (every session grouped by state, the agent's
   last message, reply and decisions), a quick composer and Settings. It began as
   an Electron app on the same `/state`; the native app replaced it and the
   Electron one is retired.
3. **Tokens as code.** ✅ Extract §11 into a shared package consumed by the Mac
   app; apply the §12 changes.
4. **Remote channel.** The hosted Catalyst relay carries sealed views and signed device commands. Sign in on the Mac to
   set it up. See [Remote channel](docs/remote-channel.md).
5. **Squeak for iPhone.** The SideStore build shows chats, decisions and diffs and sends replies. Telegram and Zoho Cliq
   carry alerts.
6. **Telegram becomes one channel among several**, fed by the same state and
   the same card rules.

### Glyph parity and Tide (2026-11-16, supersedes the 2026-11-09 glyph, legibility and matrix corrections)

Mac and iPhone share one working glyph, `SqueakIcons.TideGlyph` (§8.1): a small cloud of randomly twinkling square pixels (no band, no stream, no direction), a per-instance seed that never repeats, 30 fps cap, `loader-circle` under Reduce Motion (never a frozen glyph), drawn only on work, and it replaces every spinner, loader and matrix field (busy buttons, tool rows, Git, history, setup, queue, stream and pond marks, the phone's sending and loading states). No glyph field sits behind titles or skeletons. Every non-moving state is `StatusMark`: the triangle-alert glyph (waiting, no counts), `circle-x` (failed), nothing but a semibold title (unread), nothing (idle; no still glyph). Determinate progress bars keep their real progress. The title light on a working phone row stays (text only, off when the Mac is not answering).

### Owner correction: the workbench's proportions and arrangement (2026-11-09; colour rebuilt 2026-11-13)

The owner found Squeak for Mac 2.16.0 far too different from a dense, quiet agent workbench. Proportions, sidebar style, functionality, arrangement and the right panel's tab modularity were reworked to that shape; the colour scale is Squeak's own (§3.2: one hue and chroma from the brand, lightness per role), and Squeak keeps its name, duck, Lucide icons and its own marks (matrix working glyph, dot-grid loader, §3.3 state marks), and its own wording. This section supersedes the earlier §8.10 text where they differ.

- **Colour and material (§3.2, §11).** The workbench window is opaque: window `#13100C`, sidebar and composer `#1C1915`, cards `#26221E`, text `#ECE7E2` / `#AFAAA5` / `#7B7772`, borders white 10%; light is `#FFFFFF`, `#FCF7F1`, text `#292622` / `#67625E` / `#8A8580` (the same OKLCH hue 70° and chroma 0.009 as dark, §3.2). No glass, no behind-window material, no navy tint; the Window appearance setting is removed. The menu-bar panel keeps `panel-glass` (it floats over the wallpaper; it is not the workbench). Diff add/remove `#4ADE80`/`#F87272` (light `#16A249`/`#DC2828`). Reading text is 14/23.
- **Sidebar (256).** Top bar: Back/Forward paired after the traffic-light clearance, with the sidebar toggle at the trailing edge (⌘[ ⌘], `NavHistory`). Under it a Mac row, "<first name>'s Mac" with a chevron and the duck as its small avatar; its menu holds connection, Usage and Settings. Then three plain rows, icon and label, no key hints: **Dashboard** (the kanban workspace board with Continue last workspace), **Create** (opens New pond) and **Search** (opens the ⌘K palette; the separate search field is gone). A full-width hairline, the header "Ponds" with a small funnel menu at its right, then ponds: icon (an uploaded pond icon from the host, else the project's own, else a bold monochrome letter), bold name, a muted count of branches only when folded or when none are listed, and an always-visible "+" at the right that opens New branch. Branch rows sit indented under it, with a "+" on hover that opens New thread: `folder` icon, a stream being a folder of work (the matrix glyph while it works), the chat's title (not the bird name; the workspace and branch are in the tooltip), and the diff stat right-aligned in small mono, green +n red −n abbreviated (`DiffStatFormat`: 205, 3k, 5.5k, 102k). The selected row is a filled rounded pill (`selected`, radius 8). Rows are 38pt (pond) and 36pt (branch) at 14pt text. Footer: a compact Squeak/version block and update-options, help and Settings controls. The current installed version stays visible throughout updates. Check, available-version Install, download/preparation progress, Cancel when supported, Restart, retry/failure recovery and release notes live inline here. The options menu contains automatic-check and automatic-download preferences. Sidebar-initiated updates, including permission and delayed Sparkle focus callbacks, never open the progress window; other explicit update entry points retain their existing presentation. **A pond's menu** is exactly: New branch… (⇧⌘N), Open branch…, Open pull request…, New branch for issue…, a divider, Show in Finder, Labels…, Hide pond, Pond settings…. **Hide and labels** are the host's, per pond (`PATCH /native/projects/<key>/prefs`): a hidden pond leaves the list and a quiet "N hidden" row at its end shows them again (greyed, with Unhide in their menu). Labels… is a small popover: existing labels as toggle chips and a field to add one (1 to 24 characters, at most 8 per pond). The funnel menu lists "All ponds", each label with its count, a divider and "Show hidden"; the choice is kept, and an active label shows as a chip under the header with an × to clear (`PondFilter` in SqueakMacCore orders and filters; hidden are left out unless shown, newest first is kept). **A pond shared with you** wears a small badge on its icon's bottom-right corner (14pt in the sidebar, about a third of the tile elsewhere, so the pond page header carries it too): the sharer's initials on a `selected` disc, or a people symbol when the host sends no owner name, ringed 1.5pt in `sidebar`; its tooltip and VoiceOver say "Shared with you by <name>" (else "Shared with you"). The host sends no photo, so it is initials; your own ponds carry no badge (`PondSharing`, SqueakMacCore: shared = an active, non-local pond whose role is not owner). The funnel menu adds "Mine" and "Shared with me" under "All ponds" (kept in UserDefaults, shown as a chip with an × like a label; counts such as "N hidden" follow the scope). **Pond settings** is a page in the centre (see Pond settings in §8). **Pond rows** share the branch rows' soft hover (`selected` at 50%, `motion-quick`), a pointing-hand cursor and the tooltip "Open <pond>"; the chevron and "+" are `subtle` at rest, `muted` while the row is hovered and `ink` under the pointer. **Drag to reorder:** a pond row drags up or down with a 2pt `accent` insertion line above the target (a short strip below the last pond drops it last); its branches move with it and stay newest first inside it. Dropping switches the order to "My order"; the funnel menu's "Order" section picks "Recent activity" or "My order" (checkmarked). My order lists the saved order first, ponds not in it at the top, newest first among them (`PondOrder`, SqueakMacCore); it is the host's (`GET/PUT /native/pond-order`, keys = project id or Conductor repo name), kept in UserDefaults when the host is older than the route. Hidden and label filtering apply after ordering. **Footer update states:** the refresh icon spins (`ink`, 0.9s a turn, still under Reduce Motion) while checking and cannot be pressed again; one reserved 14pt `subtle` line under the version says "Checking…" and then "Up to date" for 4 seconds (cross-fade at `motion-standard`, no button), so a check never moves the sidebar; an update found is one quiet row, muted "Update X ready" with plain text "Install" and "Later" (no filled button, no accent) and a collapsed "What's new"; "Later" hides the row for that version (kept in UserDefaults, a newer version shows it again) and puts a small `muted` dot on the footer's refresh icon, which brings the row back when pressed; a downloaded one "Version X is ready" with plain "Restart to update", in the block above the version row. **Every action in the footer's update area looks like Install:** 12pt plain text, no fill, border or colour, the first action `ink` medium and the rest `muted` regular (Restart to update, Cancel while downloading or waiting, Try again and the recovery links on a failure, Restart now for the engine), after one muted status line; progress is a thin `ink` bar or muted percent text (`UpdateFooterRow` in SqueakMacCore holds the per-state mapping). The sidebar's check never opens a window or sheet. **Update row, what keeps running:** with a Squeak chat working the line adds "· 3 chats keep working" (chats live in the session host, so an app update does not stop them). Install asks only when it would lose something, a terminal tab running a command ("2 terminal tabs are running commands. Installing closes them.": Install when free, default, Install now, Cancel); "Install when free" turns the row into "Installs when your terminals are free" with a plain Cancel and installs as soon as no tab is busy (kept across a relaunch). A deferred engine (session host) update shows one more muted line, "Engine update waits for N chats", with a plain "Restart now" that confirms ("Restarting stops N running chats."); the host restarts by itself once no chat runs. The quick composer's unsent text is kept across a relaunch. The sidebar is never narrower than 200pt (a saved width below that is raised on load).
- **Real projects only.** The sidebar lists Squeak's own projects and Conductor's repos. Terminal and headless sessions in other folders (`.context/tab-release`) go in one folded group at the bottom, "Other sessions" (`SidebarSections.split`).
- **Centre.** Top bar: the repo's icon, "repo › branch" and a ··· menu (copy branch, reveal folder, Open in Conductor) at the left; at the right the target branch (`origin/<base>`), the rules shield, the open-in control (icon and chevron, bordered), the git action only while the right panel is closed, and the panel toggle. Tab row under it: each chat tab has a drag handle, its title and a 2pt underline when active; "+" after the last tab; a history button at the far right reopens the last closed tab (⇧⌘T). `ChatTabs` holds the close rules.
- **Transcript.** No "Worked · N steps" fold: every thinking block is a brain-icon "Thinking" row with its text below in muted body text; every tool call is its icon (">\_" for a command), a plain description and the target in a mono chip, at 14pt. The running line is Squeak's matrix glyph (`WorkingGlyph`: style `mark`, `ink`, 26×15pt) and the clock with tenths ("2m, 38.1s", `ElapsedFormat.live`), with the "Next request" or "Next update" button, 1pt border, at its right. "Expand all" and ⌃O still open every detail.
- **Composer.** One tall rounded box (about twice the old height, `surface` fill, 1pt `line`), the placeholder "Tell <agent> what to do next", "⌘L to focus" at the top right while empty, and one bottom row: model and effort with a chevron (and the mode chip) at the left; at the right attach, a context ring, "+" (attach, mention a file, run a command), dictate and a square send or stop button (ink tile with a square cut out). The "send / new line" hint row is gone; a problem in words still shows under the box.
- **Right panel (~30%).** The git primary action (Create PR and its dropdown) sits on a top row above the panel; its dropdown holds the git actions and "Pull request and checks…" — **Checks moved there**, out of the tab row. Upper tabs: All files, Changes with its count, Review, then search, a tree/list toggle and a ··· menu (`InspectorTab`). Changes: "N files changed" with +adds −dels, then rows with the folder dimmed and the file name bright, +n −n at the right and a small status square (`ChangeListing`). The lower part has its own tab row: a collapse chevron, the terminal tabs themselves ("Terminal", "Terminal 2", ...) and "+" (`InspectorLowerTab`; Setup and Run left this panel). The terminal moved here from the bottom panel; ⌘J toggles the lower part (and opens the panel if it was closed). Its height is remembered. Inspector tabs are ⌥⌘1–3.
- **Not done / open.** The target's Artifacts and Browser tabs; unread dots in a copper accent are not drawn (Squeak's unread is weight).

### Update and fullscreen behavior (2026-11-10)

The main window is created only after AppKit has actually switched to regular application policy,
including the brief Dock-settling delay after an update. A queued request survives that delay;
closing windows cancels it. The main window normalizes its collection behavior when attached and
after activation: managed and fullscreen-primary, clearing fullscreen-none and auxiliary/panel flags.
The native green button and existing Control-Command-F action remain the system's fullscreen controls.

Sidebar update progress uses the shared UpdateFlow; no second update engine or download path is added.
The footer owns presentation when it initiates a check or action. Permission remains an explicit choice
in the footer. The app menu can still explicitly request the update window.

The workbench extends its entire clipping and pane-toggle coordinate space into the title bar;
individual columns must not ignore the top safe area independently. The native windowed title bar,
fullscreen layout and restored window share the same visible header geometry.

The popup presents a single update card. A current check, offer, download, preparation, restart or
failure takes precedence over the previous launch's "Updated to" notice. Progress and wrapping
actions use workbench surfaces and colours. Release feeds also offer signed Sparkle delta archives
from the two most recent locally cached releases, retaining the full DMG when a patch is unavailable
or cannot apply. Patches and their appcast are published together; unreferenced patches are pruned.

The earlier menu-bar redesign is included in this desktop build: a 400pt panel capped at 640pt,
workbench surfaces, Chats/Usage/Controls tabs, compact rows and expandable quick answers. The popup's
Quick message hint comes from the active global shortcut (double-tap Control by default, with its
configured fallback); it has no local Command-K binding, which remains the command palette's.

Menu attachment refinement (2026-11-11): in-app dropdowns use a 2pt gap below their triggering control and a neutral selected background while open. Placement follows the anchor’s current bounds after layout and window resizing. Near the bottom edge a dropdown opens above its control; at the right edge it aligns to the control’s trailing edge. Submenus flip beside their parent, and context menus retain their pointer anchor. All positions respect the display’s visible frame (`MenuPlacement`, tested with secondary-display origins).

### Web workspace navigation (2026-11-11)

The web app follows the Mac workbench's warm surfaces and system typography. It keeps a smaller
remote workflow: find a chat, read and answer, start a chat, check plan limits and manage the
connection. Desktop navigation keeps Dashboard, Search and Needs you above an independently
scrolling pond tree, with Usage and Settings in the footer. The Mac connection row opens Settings.
Dashboard always returns to the board; the board's attention count and usage summary open their
respective screens. The details toggle appears only while a chat is open.

On phones, Dashboard, Needs you, Chats, Usage and Settings sit immediately below the header,
so the floating Report button stays clear of navigation. New chat remains in the header with
an accessible name. Dashboard columns wrap into two columns on medium screens and become
swipeable columns with explicit tabs on phones. Usage shows Claude and Codex side by side on
wide screens and stacked on narrow ones; readings, reset times, refresh and details keep the
existing Mac-sourced behavior. The Report widget retains its default appearance and placement.

Web pond identity refinement (2026-11-11): filters, dashboard cards, the pond tree, the
Ponds list and attention cards share the Mac-provided pond logo. Missing or rejected
artwork uses a neutral initial; project-name hashes never paint identity dots or selection
borders. Dashboard and attention status words stand alone. Sidebar and search states use
small neutral glyphs, with amber for an approval and red for a failure. Connection and
unread dots remain functional indicators. On phones, pond filters scroll in their own row
and agent filters occupy a separate visible row.

Native menu sizing correction (2026-11-11): the shared menu presenter owns the whole
panel frame. Its NSHostingView disables automatic window sizing so a SwiftUI content
update cannot shrink the panel after placement and leave a gap from the trigger.
Measured height changes apply size and position together, keeping dropdowns and submenus
attached as their contents change.
