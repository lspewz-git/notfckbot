# NotFckBot panel design

Browser identity: the shared site title is `NotFckBot` in personal and admin views and at sign-in.
`admin/favicon.svg` reuses the existing Lucide clapperboard on the amber logo tile.

## Current audit decisions

- Year Recap Schedule separates sent and queued counts and lists per-chat delivery states in native
  expandable rows with the shared chevron. Details show the last successful send date or the reason
  for waiting/skipping and delivery errors. Legacy receipts keep dates without claiming schedule
  attribution. Each new date/hour sends independently of earlier sends. Approved8Dec.

- Year Recap Schedule offers every calendar month within the400-day booking horizon, plus its saved date.
  The existing date dropdown/hour/switch remain; no winter-only helper. EN/RU desktop/mobile states are
  captured in `.claude/schedule-browser-final/`; `recap-schedule-any-date` is registered for artifact refresh.

- Year Recap uses the client `.modal-sheet.app-sheet` frame for preview, background editing and sending.
  The frame owns close/grabber; `.tc-scroll` owns content scrolling. The editor has one Save action;
  sending retains its safe Cancel. Card buttons open the existing image viewer at4:5 without cropping;
  ordinary posters return to2:3. Backgrounds/Schedule failures offer Try again; both time controls stay
  locked during a schedule save, including a tab return. The six-card artwork/palette is unchanged.
- Recap interaction approved1Dec: Cards/Backgrounds/Schedule fit together on phones. A stored chat's
  name and six thumbnails form one preview button with a client chevron; there is no separate row menu
  or duplicate Preview. Create/Update appear only for missing/stale sets. File cleanup is explicit and
  secondary: Clear files for the year, Delete card files in its preview, both with confirmation.
  Cleanup waits for image reads and pending deletion; a late deletion cannot dismiss another preview.
  Background tiles edit directly with a Lucide pencil, without repeated Change background buttons.
  The editor uses Save and No image. Picture removal shares the client's44px target/30px circle and
  Lucide X, without the window-close action class. Outline controls and the dim slider keep the shared
  touch height; background tiles and preview rows keep the common keyboard focus ring.

- Title cards have no separate catalog source action (29Nov). Keep Kinopoisk after the description
  and the actual provider beside rated scores; source metadata still supplies factual genres.
- Client confirmation approved29Nov: reuse `.modal-sheet.app-sheet`, `.sheet-content`, `.sheet-head`
  with its centred19/24 title, `.sheet-close` (44px target/30px circle) and44px sheet buttons.
  Phones use the common grabber/swipe and bottom attachment; desktop keeps the client dialog width.
  Run update check uses primary/secondary buttons; destructive confirmations retain `--danger-bg`.
  Close dismisses and clears the pending return; Cancel/Escape preserve the return flow.
- Keep Update check below dashboard content. Keep chat/subscription filters in one horizontal scrolling
  row. Do not move the check up, add a Details disclosure or wrap filters.
- Dashboard counts and chat-type labels use EN/RU resources; stored Telegram types are unchanged.
- Mode, Block chat, Proxy and Broadcast editors use the client title-card scroll structure: a stationary
  outer frame owns the grabber and close; `.tc-scroll` contains the form and actions. Content scrolling
  never moves the grabber/close or stretches the frame; a downward dismissal moves the whole frame.
  Fields and44px actions do not shrink. These editors have no duplicate Cancel button; use close,
  backdrop or a swipe to dismiss, Escape to return. Confirmations retain their explicit safe choice.
  Close clears the pending menu return centrally.
- Calendar rows keep episode code and season premiere/finale together, with the episode name on its
  own secondary line. Film release/country labels retain the separate +N counter.
- Settings describes connections, bot operation and alerts. Its deliberate equal-height columns remain.
  Old audit mockups are not design references.

Page loading and Privacy (28.11, deployed/pushed078811f): the existing Onest/JetBrains Mono weights are served locally
with optional display; layout and controls are unchanged. Privacy now says fonts come from the panel's
server and is dated28Nov, independently of Terms18Nov. Existing legal acceptance asks once after deployment;
versionless/stale clients must reload before recording acceptance. Eight clipped EN/RU desktop1440/WebKit iPhone375 date/font captures inspected at
`previews/page-speed/`; `privacy-en`/`privacy-ru` are registered in shoot.js. Both artifacts explicitly deferred
by the user on28Nov alongside the existing batch. Assets use esbuild with hashed URLs, lazy admin/Chart.js
and a complete generated static preload graph. Rebuild admin/dist after source edits.

Account mode navigation (28.11, deployed/pushed fe595e8): the Account page puts Admin panel in its own
View group before the chat choices. In admin mode it has a check, while chats have chevrons under
Open personal view. Personal mode checks the selected chat and gives Admin panel a return chevron.
No Current view / "Вы сейчас здесь" helper. Group roles use neutral Group · admin / Группа · администратор.
Existing user-only and system-account restrictions remain. Captures: `previews/account-context/`.
Both published artifacts await the requested refresh timing.

Catalog search names (28.11, deployed/pushed a8f9489): the primary title follows the interface language. A smaller,
muted English title appears beneath it only outside the English interface; never show Russian
secondary names in English. Hide missing and duplicate English names. Primary names wrap; the English
line uses the existing 13px token and wraps to two lines. Personal and admin search share the renderer.
Both names arrive in the search response, with no later name replacement. Captures:
`previews/bilingual-search-implemented/` (EN/RU, desktop and WebKit iPhone). All four scope/language
states are registered in shoot.js; user explicitly skipped both artifact updates for this release.

Language preference transition (27.11, deployed/pushed efddf2a): keep the existing row and chevron visible while saving.
Use busy/aria-disabled semantics with the click guard; native disabled hides the group's chevron and
shifts the value. Do not repaint the departing page before its language reload. Same-locale mode
changes update only the value/help text; failures keep the existing row/value. Captures:
`previews/language-row/` (EN/RU saving state, desktop and WebKit iPhone); both artifacts remain deferred.

Catalog-name startup repair (27.11, deployed/pushed 2db5d0e): names arrive in the selected language together with page
data. Render them once, without a separate browser lookup, name replacement or translation skeleton.
The bounded server cache is locale-specific; browser storage is not required. A catalog outage keeps
known translations, including expired ones, or stored text when no translation exists. Card description
enrichment does not rename the card or its poster. Bot records and notifications keep their own names.
Clipped EN/RU desktop/WebKit iPhone captures: `previews/catalog-payload/` (first ready render).
Both published artifacts remain in the already deferred refresh batch.

Title rating copy (27.11, deployed/pushed bde8bc6): unrated cards say "Not rated yet" / "Пока нет оценки"
without naming a catalog. Rated cards retain their score and actual provider. Same shared renderer
in search, Following, Calendar and admin details. Cropped EN/RU desktop/iPhone captures:
`previews/ratings-fixes/`; both artifacts await the already deferred refresh.

Year Recap audit repair (27.11, local): the existing rating card now labels the actual source
(TVmaze / TMDB / Каталог). No new controls or layout. Cropped real-card captures:
`previews/year-recap-fixes/{desktop,mobile}/best-tvmaze.png`; the `recap-rating-source` state is
registered in `shoot.js` using real locally rendered fixture cards. Both published artifacts
are deferred at the user's request (27.11), together with the existing pending localization/source changes.

The one local description of how the panel looks and why. Read it before any UI work (CLAUDE.md
points here). Area details and measurements: `.claude/notes/panel.md`.

## Where the design lives

In order of authority:

Code supplies exact tokens and current rendering. Existing legacy admin markup is not an approved
visual precedent: when reworking it, use the client reference components described here. A stale
artifact or historical screenshot never overrides these current approved rules.

1. **Code** - `admin/css/base.css` (every token), the other stylesheets, `admin/index.html`
   (Lucide `<symbol>` sprite). A raw colour, size or radius outside `base.css` is a bug
   (`tests/unit/css-tokens.test.js` fails on a raw colour).
2. **This file** - rules, product decisions and how we work.
3. **Design system artifact** (Claude Design reads it) - https://claude.ai/artifact/69ni8xxtBQ6i9f7WWaER7w.
   Built from code by `.claude/design-system/tools/` (`tokens.js`, `extract.js`, `shoot.js`,
   `build-index.js`; upload ids in `blobs.tsv`, screen list in `shots.json`). Local copy:
   `.claude/design-system/project/` (README, tokens, component cards). Every screen and state as
   screenshots: `.claude/design-system/upload/screens-desktop/` (1440×900, Chromium) and
   `screens-iphone/` (iPhone 12 mini, WebKit, the full 375×812 screen at 2× - Playwright's preset
   viewport is only Safari's 375×629, so `shoot.js` overrides it); what each file shows - the README in
   `project/assets/Screens desktop|iPhone/`. Covers sign-in, the personal tabs and every admin
   section.
4. **Design canvas** (Claude Design) - https://claude.ai/artifact/QsVwSzvNrUM7UY7XPXHBT8.
   `#page-current` "Current (as built)": screenshots from the design system plus "No screenshot yet
    - recreated from code" HTML copies. `#page-proposals`: mockups of changes. "To delete": old
      screens, removed by the user by hand.

Screenshots in the artifacts don't update themselves: they are as of the last refresh. When the
code and a screenshot disagree, the code wins and the screenshot is refreshed.

## How we work

- A change lands in `admin/` first; then the design system is refreshed from code and only the
  changed files are published. Then the canvas's Current screenshots are replaced.
- Both artifacts hold every screen and state, phone and desktop; a new screen or state is added
  to `shoot.js`. The refresh may be put off at the user's word, never dropped: what is owed is
  listed under "Pending artifact refresh" in the local `CLAUDE.md` until it is published.
- New or reworked UI: a mockup first (canvas Proposals or an interactive show_widget), code only
  after the user's yes. Mockups copy the real screens exactly and change only what is proposed.
- When a mockup is built, ask the user whether to delete it or move it.
- A proposal made in an artifact (token edit, comment) is read back by link and applied to code.
  Artifacts are the exchange channel, no archives.
- Verify before any claim (screenshots, files, measurements). Depart from the real look only in
  agreed points.

## Colour

One dark theme. Surfaces step up for depth; edges are hairlines; no shadows on the page itself,
only on what floats (sheets, popovers, toasts, dialogs, the tab bar).

| Token                                           | Value                             | Use                                                                    |
| ----------------------------------------------- | --------------------------------- | ---------------------------------------------------------------------- |
| `--bg`                                          | `#0f0f0f`                         | Page, icon rail                                                        |
| `--surface-1`                                   | `#1a1a1a`                         | Cards and groups                                                       |
| `--surface-2`                                   | `#242424`                         | Hover, rows, inputs, the details group in a sheet                      |
| `--surface-3`                                   | `#2a2a2a`                         | Selected, tooltips, secondary buttons, a sheet's close and icon        |
| `--surface-overlay`                             | `#1c1c1c`                         | Sheets, dialogs, toasts, dropdowns                                     |
| `--border` / `--border-row` / `--border-strong` | white at 6% / 5% / 10%            | Card edges / between list rows / control edges                         |
| `--text` / `--text-secondary`                   | `#f2f2f2` / `#d4d4d4`             | Body / icons and chips                                                 |
| `--text-dim` / `--text-help`                    | `#a3a3a3` / `#8f8f8f`             | Meta, captions, inactive tabs / helper lines under a group             |
| `--text-faint`                                  | `#6b6b6b`                         | Decoration only (chevrons); fails AA                                   |
| `--accent` / `--on-accent`                      | `#f5a524`                         | See below                                                              |
| `--primary` / `--on-primary`                    | `#f2f2f2`                         | Primary button: inverted, light with dark text                         |
| `--success` / `--warning` / `--danger`          | `#5fd08a` / `#e8b04a` / `#f2836b` | Statuses only; `*-soft` fills                                          |
| `--danger-bg`                                   | `#382926`                         | Destructive button: this fill with `--danger` text, never a coral fill |
| `--focus-ring`                                  | `#7aa7ff`                         | Keyboard focus                                                         |
| `--recap-1` … `--recap-6`                       |                                   | Year recap cards only                                                  |

- **Accent is brand and "yours personally"**: the logo, avatars, switches and radios that are on,
  the Terms checkbox, "today" in the calendar, the bell and Notify me, the rating star, charts and
  the recap. Never ordinary buttons, links or text; the active nav item uses plain foreground.
- **Green means status only.** Colour in general means status.

## Type

- **Onest** (`--font-sans`, UI, covers Cyrillic) and **JetBrains Mono** (`--font-mono`: IDs, IP
  addresses, logs), served locally with `display=optional`. Numbers and dates use tabular figures.
- Base 14px / 1.4. Admin page titles 36px / 600 / -0.03em; personal tab titles 28/34 700; stat
  figures 44px / -0.035em; card titles 17px / 600; small 13px; captions 12px.
- Inputs at least 16px so iOS Safari does not zoom on focus.

## Space, shape, size

- 4px grid (`--space-1` … `--space-8`), 4/8 steps. Page gap 12px; phone sides 16px; cards padded
  20–24px; list rows 12–15px.
- First row of a screen: `var(--top-inset) + 12px`. The bottom respects `--bottom-inset`. Both
  carry Telegram's safe areas through the bridge (no Telegram SDK).
- Radius: `--radius-sm` 8, `--radius` 10, `--radius-md` 12 (rail items, logo), `--radius-card` 18
  (grouped cards), `--radius-lg` 20 (dashboard cards), `--radius-sheet` 24, 999 for pills, chips
  and switches. Avatars: a person is a circle, a group a rounded square (`--radius-avatar-group`
  28%).
- `--control-h` 36px with a mouse, 44px on touch (`pointer: coarse`). Anything drawn smaller keeps
  a 44px invisible hit area (`::after` with negative `inset`). Back button: a 34px circle in a 44px
  zone; sheet header buttons 32px in 44px.
- Cards and groups never use `overflow: hidden` (it cuts the focus ring).

## Layout

- Desktop: a 180px rail with labels (`--rail-width`), content up to `--page-max-width` 1320px,
  centred. Admin actions and About follow the main navigation with a divider; they are not pinned to the viewport bottom.
- ≤1024px: a floating bottom tab bar (`--tabbar-h` 56px, glass over blur, low like Telegram's).
  Admin sections without a tab go to the More sheet.
- ≤760px: tables become cards with their actions behind "⋯".

## Components

The reference look for every screen: Account settings, Devices, Chat settings, the sign-in screens
and the personal tabs (commit 5a0598a and redesign v2, `panel.md`).

- **Tab header:** h1 left, the chat chip (36px pill) right, then the search pill.
- **Grouped cards** (`.group-card`): rows at least 56px, 36px icon tile, label, value or status on
  the right, chevron in `--text-faint`; helper line under the group in `--text-help`; section
  labels above in `--text-dim`.
- **Bottom sheets** (`--surface-overlay`, `--radius-sheet`): on phones a grabber, closed by a swipe
  down past 30%; Telegram's vertical swipe is off (`web_app_setup_swipe_behavior`). Nested: back
  arrow left of the title, close icon right; back returns one level, close and the backdrop close
  the whole flow.
- **Dialogs:** native `<dialog class="modal">` only through `openModal()`. It carries the
  `--scrim` dim itself; `::backdrop` stays clear. Toasts and dropdowns over an open dialog go
  inside it.
- **Title card:** every series or film sheet is `titleCard()` (`admin/js/title-card.js`): 64×96
  poster, kind line, rating, genres, date block, 3-line overview with Show more, Open on
  Kinopoisk right after the overview, Notify me folded into one row, actions.
- **Search:** a pill with its own clear. On a tab it filters that tab's list; catalogue search is
  the "+" on Following. Result rows: Follow or "✓ Following".
- **Chips** for categories and years: pills, the selected one inverted.
  Admin list category rows in Chats, Series and Films start 12px below the search pill.
- **Switch** (`.switch`) for every on/off setting: label left, switch right, accent when on.
- **Buttons:** primary inverted; outline for secondary on cards; destructive `--danger-bg`.
- **Admin:** stat cards (label, 44px figure, optional quiet secondary; only real numbers), service
  statuses (7px dot + short label, each opens its dialog; any error raises a banner), lists on
  cards split by `--border-row` with no fills. Account page uses the shared client groups and chat rows; the selected chat is checked. Sign out uses the danger colour.
- **Icons:** Lucide only, 24px grid, 2px round stroke, `currentColor`; 19–20px in rails and rows.
  A new one comes from Lucide, never drawn by hand.

## Interaction and accessibility

- Focus: `:focus-visible` ring (`--focus-ring`, 2px, offset 2) everywhere, touch screens included
  (an external keyboard on a phone sees it). On touch, code moves focus only where a screen reader
  needs it (a screen's title, a field with an error). `.modal-content` never draws the ring.
- Hover changes background or colour over 150–200ms; nothing moves.
- Admin rail items are `<button>`s; personal navigation uses links. Both stay inside `<nav>`; the current one has
  `aria-current="page"`.
- Historical axe coverage is verification evidence, not a current blanket accessibility guarantee.

## Content and voice

- English and Russian UI (26.11, local implementation): automatic uses Telegram's language in the Mini App
  and the browser's language elsewhere; unsupported languages fall back to English. An account choice in
  Account settings → Preferences → Language (Automatic / English / Русский) overrides detection on every
  device. The existing picker sheet applies and saves a choice; a reload preserves the current page and
  Telegram notification target. i18next and translation dictionaries are served locally.
  The Language helper describes automatic detection only in Automatic mode; a manual choice names the
  selected language and confirms that it is saved in the account.
- Sentence case on every label and button. Catalog title names follow the account's selected language;
  user/chat names keep their own language. Missing catalog translations keep the stored name. Card descriptions
  use the selected catalog locale in a separate cache; TVmaze's factual genres keep their source.
  Keep usable descriptions in the selected language when catalog enrichment fails or returns no text.
  Genre labels use the same locale formatter in cards, Released and Statistics; source genre membership
  stays intact. Page-size accessibility labels translate the whole phrase. Native automatic language
  survives reload when browser storage is unavailable; only a cosmetic language code is retained.
  The bot's
  buttons are Russian ("Да, это я", "Это не я", "Настройки → Вход по коду").
- Terms: Series / Films (not Serials / Movies); Follow / Following / Unfollow.
- Short lines; a toast confirms in a word ("Unfollowed"). Errors say what went wrong and stay on
  the sheet. Dates are the chat's own, shown as "15 Jul 2016", "Friday".

## Product decisions

- Sign-in: the "I accept the Terms of Service and the Privacy Policy…" checkbox sits above the
  sign-in methods; nothing starts without it. "Before you start" appears after a sign-in without
  it or when either document has a new version.
- No cookie banner: only the strictly necessary `nfb_session` and `nfb_device`, described in the
  Privacy Policy. The documents' texts are checked by a lawyer.
- Desktop QR is a tile, as on the phone (not shown right away).
- Calendar bell = "the bot will message you about this". Not clickable; the whole row is.
- The "The bot messages you on …" line in a calendar card sits in the date block.

## Open proposals

On the canvas, Proposals page:

1. **Personal account vs admin.** The admin's own subscriptions live in their personal account;
   the admin area is only the app. Series and Films leave the admin area; changing the mode and
   removing another chat's subscriptions move to a new "Subscriptions" item in the chat's action
   sheet (Chats → "⋯"). Dashboard trends: growth green, neutral grey. Mockups being agreed; no
   implementation prompt yet.
2. **Notification time.** Calendar rows without a time (bell + "in N days"), a footnote "The bot
   will message you about these." under the list; in the title card a line under the date block:
   "The bot will message you on Nov 12, around 09:00". The check interval is never shown. Prompt
   handed to Claude Code 24.11 (`.claude/design-prompts/bell-notify-time.md`).
