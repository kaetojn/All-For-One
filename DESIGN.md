---
name: All For One
description: The owner's attendance card. Two-colour print on card stock, a round vermilion stamp for every day they show up.
colors:
  stock: "#e5ecf1"
  sheet: "#f3f6f8"
  print: "#13294b"
  print-2: "#44566f"
  print-3: "#5f6f85"
  rule: "rgba(19, 41, 75, .16)"
  edge: "#74839a"
  fill: "rgba(19, 41, 75, .06)"
  on-print: "#f3f6f8"
  stamp: "#d8431b"
  stamp-text: "#b3340d"
  stamp-soft: "rgba(216, 67, 27, .1)"
  pencil: "#545a62"
  pencil-soft: "rgba(84, 90, 98, .08)"
  stop: "#a8132b"
  stop-ink: "#ffffff"
  stock-dark: "#0d1524"
  sheet-dark: "#142036"
  print-dark: "#e3eaf3"
  print-2-dark: "#a3b3c8"
  print-3-dark: "#8c9db4"
  rule-dark: "rgba(227, 234, 243, .15)"
  edge-dark: "#7d8ea6"
  fill-dark: "rgba(227, 234, 243, .06)"
  on-print-dark: "#0d1524"
  stamp-dark: "#ff6a3d"
  stamp-text-dark: "#ff8b66"
  stamp-soft-dark: "rgba(255, 106, 61, .14)"
  pencil-dark: "#b4bac2"
  pencil-soft-dark: "rgba(180, 186, 194, .08)"
  stop-dark: "#c41e3a"
  stop-ink-dark: "#ffffff"
typography:
  display:
    fontFamily: '"Avenir Next Condensed", "SF Pro Display", "Arial Narrow", system-ui, sans-serif'
    fontSize: "3rem"
    fontWeight: 800
    lineHeight: 0.95
    letterSpacing: "-0.02em"
  headline:
    fontFamily: '"Avenir Next Condensed", "SF Pro Display", "Arial Narrow", system-ui, sans-serif'
    fontSize: "2.1rem"
    fontWeight: 800
    lineHeight: 1.02
    letterSpacing: "-0.015em"
  numeral:
    fontFamily: '"Avenir Next Condensed", "SF Pro Display", "Arial Narrow", system-ui, sans-serif'
    fontSize: "2rem"
    fontWeight: 800
    lineHeight: 1
    letterSpacing: "-0.01em"
    fontFeature: '"tnum"'
  page-title:
    fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'
    fontSize: "1.9rem"
    fontWeight: 700
    lineHeight: 1.1
    letterSpacing: "-0.02em"
  title:
    fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'
    fontSize: "1.06rem"
    fontWeight: 700
    lineHeight: 1.3
    letterSpacing: "-0.005em"
  body:
    fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.5
    fontFeature: '"tnum"'
  label:
    fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'
    fontSize: "0.875rem"
    fontWeight: 600
    lineHeight: 1.4
  button:
    fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'
    fontSize: "0.95rem"
    fontWeight: 650
  tab:
    fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'
    fontSize: "0.75rem"
    fontWeight: 700
rounded:
  square: "0"
  focus: "6px"
  sm: "10px"
  md: "12px"
  card: "16px"
  sheet: "20px"
  pill: "99px"
  round: "50%"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "14px"
  xl: "20px"
  section: "28px"
components:
  button-secondary:
    backgroundColor: "transparent"
    textColor: "{colors.print}"
    typography: "{typography.button}"
    rounded: "{rounded.sm}"
    padding: "0 18px"
    height: "44px"
  button-primary:
    backgroundColor: "{colors.print}"
    textColor: "{colors.on-print}"
    typography: "{typography.button}"
    rounded: "{rounded.sm}"
    padding: "0 18px"
    height: "44px"
  button-go:
    backgroundColor: "{colors.print}"
    textColor: "{colors.on-print}"
    rounded: "{rounded.md}"
    height: "56px"
    width: "100%"
  button-quiet:
    backgroundColor: "transparent"
    textColor: "{colors.print-2}"
    padding: "0 4px"
    height: "44px"
  button-link:
    backgroundColor: "transparent"
    textColor: "{colors.print}"
    padding: "0 2px"
    height: "44px"
  chip:
    backgroundColor: "transparent"
    textColor: "{colors.print}"
    rounded: "{rounded.pill}"
    padding: "0 16px"
    height: "44px"
  chip-selected:
    backgroundColor: "{colors.print}"
    textColor: "{colors.on-print}"
    rounded: "{rounded.pill}"
    padding: "0 16px"
    height: "44px"
  chip-warning:
    backgroundColor: "transparent"
    textColor: "{colors.stop}"
    rounded: "{rounded.pill}"
    padding: "0 16px"
    height: "44px"
  chip-warning-selected:
    backgroundColor: "{colors.stop}"
    textColor: "{colors.stop-ink}"
    rounded: "{rounded.pill}"
    padding: "0 16px"
    height: "44px"
  input:
    backgroundColor: "transparent"
    textColor: "{colors.print}"
    rounded: "{rounded.square}"
    padding: "8px 0 9px"
    height: "44px"
  rowlink:
    backgroundColor: "transparent"
    textColor: "{colors.print}"
    rounded: "{rounded.square}"
    padding: "10px 2px"
    height: "56px"
  stop-block:
    backgroundColor: "{colors.stop}"
    textColor: "{colors.stop-ink}"
    rounded: "{rounded.square}"
    padding: "20px"
  stop-inline:
    backgroundColor: "transparent"
    textColor: "{colors.stop}"
    rounded: "{rounded.square}"
    padding: "14px 16px"
  notice:
    backgroundColor: "transparent"
    textColor: "{colors.print}"
    rounded: "{rounded.square}"
    padding: "14px 16px"
  pencil-note:
    backgroundColor: "{colors.pencil-soft}"
    textColor: "{colors.pencil}"
    rounded: "{rounded.md}"
    padding: "14px 16px"
  tick:
    backgroundColor: "transparent"
    rounded: "{rounded.round}"
    size: "52px"
  set-mark:
    backgroundColor: "transparent"
    textColor: "{colors.print-2}"
    rounded: "{rounded.round}"
    size: "48px"
  stepper-button:
    backgroundColor: "transparent"
    textColor: "{colors.print}"
    rounded: "{rounded.round}"
    size: "56px"
  effort-cell:
    backgroundColor: "transparent"
    textColor: "{colors.print}"
    typography: "{typography.numeral}"
    rounded: "{rounded.sm}"
    height: "52px"
  effort-cell-selected:
    backgroundColor: "{colors.print}"
    textColor: "{colors.on-print}"
    rounded: "{rounded.sm}"
    height: "52px"
  nav-tab:
    backgroundColor: "transparent"
    textColor: "{colors.print-3}"
    typography: "{typography.tab}"
    rounded: "{rounded.sm}"
    height: "54px"
  nav-tab-active:
    textColor: "{colors.print}"
  toast:
    backgroundColor: "{colors.print}"
    textColor: "{colors.on-print}"
    rounded: "{rounded.pill}"
    padding: "10px 18px"
  sheet:
    backgroundColor: "{colors.sheet}"
    textColor: "{colors.print}"
    rounded: "{rounded.sheet}"
    padding: "10px 20px 22px"
  auth-card:
    backgroundColor: "{colors.sheet}"
    textColor: "{colors.print}"
    rounded: "{rounded.card}"
    padding: "30px 26px"
---

# Design System: All For One

## Overview

**Creative North Star: "The Attendance Card"**

The app is the owner's attendance card. Showing up earns a stamp, and the card is the record. It is printed in two spot colours on card stock: Prussian-blue print ink carries every rule, word and number, and vermilion stamp ink appears only where the owner did something (a check-in, a finished set, a trained day). Claude's notes are written in graphite pencil beside the print. It refuses both the cream journal it replaced and the black-and-neon fitness dashboard.

Structure comes from printing, not from boxes: 1.5px print-ink rules above and below each part of the card, hairline rules between rows, and dotted perforation tear lines between sections. Type is the phone's own bold sans, with a condensed face for numerals and big titles so a day count or a weight reads at a glance mid-set. The column is a single 480px phone card used with one hand.

Motion is felt, not seen: screens push and pop sideways, the exercise thumbnail grows into the set-mode photo, the sheet slides up, and a stamp lands with a short spring. All of it is cut under reduced motion.

**Key Characteristics:**
- Two inks on card stock: print for structure and type, stamp for what the owner did, pencil for Claude.
- Printed rules (1.5px print, 1px hairline) and perforation lines instead of shadowed cards.
- Round stamps with a per-day lean and ink grain; ringed means checked in, solid means trained.
- A square crimson block for stop messages, the one shape and colour nothing else may use.
- Bold system sans plus condensed numerals; no web fonts, no dependencies.
- 44px minimum targets throughout; the main actions are 52-56px.
- Light card stock and night-blue stock are both first-class, swapped by `prefers-color-scheme`.

## Colors

Two spot colours and a pencil on pale card stock, plus one crimson reserved for stopping. Every token has a `-dark` counterpart.

### Primary
- **Prussian Print** (`print`, dark `print-dark`): all type, every structural rule, primary and go buttons, selected chips and effort cells, the toast, chart lines, the today outline on the card. On dark it inverts to pale print on night stock.
- **Faded Print** (`print-2`): secondary text, meta lines, row values, field labels. **Pale Print** (`print-3`): weekday letters, past-day numerals, inactive tabs, placeholders, chevrons.

### Secondary
- **Vermilion Stamp** (`stamp`, dark `stamp-dark`): stamps on the card, ticks, set marks, the done-exercise dots, chart data points (each one a weigh-in the owner made). It also marks where the owner is writing right now: the focus ring, the text caret, the underline of a focused field.
- **Stamp Text** (`stamp-text`): the darker vermilion used when stamp ink must carry small text. **Stamp Wash** (`stamp-soft`): text selection.

### Tertiary
- **Graphite** (`pencil`, `pencil-soft`): Claude's notes and reviews, written on a faint graphite wash with a wavy hand-ruled underline on the byline; the small "new" dot on tabs and rows.

### Stop
- **Crimson** (`stop`, `stop-ink` white): the stop block, the inline stop message on the finish screen and Train, and the Warning signs chips.

### Neutral
- **Card Stock** (`stock`): the page. **Sheet** (`sheet`): the Log today sheet, the sign-in card and the knockout inside solid stamps. **Edge** (`edge`): 1.5px control borders, dashed empty rings, perforation dots (3:1 against stock). **Hairline** (`rule`): 1px rules between rows, dashed empty-day rings, chart gridlines. **Tint** (`fill`): image placeholders, pressed rows, meter tracks, code blocks.

### Named Rules
**The Two Inks Rule.** Print ink is the system; stamp ink is the owner's hand. Vermilion marks only what the owner did or is doing (stamps, ticks, set marks, their data points, focus and caret). Never use it for labels, loading, plan status or decoration.

**The Stop Is Crimson Rule.** Crimson belongs to stop messages and the Warning signs chips alone. Caution is an outlined print-ink notice; a failed save is the print-ink toast reading "Not saved."; neither is ever crimson.

## Typography

**Display Font:** "Avenir Next Condensed" (with SF Pro Display, Arial Narrow, system-ui) for numerals and big titles
**Body Font:** the platform system sans (`system-ui`, San Francisco on Apple devices)

**Character:** a printed card's heavy condensed numbers over the phone's own bold sans. No web fonts are loaded; the device's faces are the faces.

### Hierarchy
- **Display** (800, 3rem, 0.95, condensed): the Today day count ("Day 7").
- **Headline** (800, 2.1rem, 1.02, condensed): today's workout name in the anchor; set-mode exercise names at 2rem.
- **Numeral** (800, 2rem, 1, condensed, tabular): stat values, stepper values (1.9rem), effort cells (1.25rem), card-day numerals (600, .95rem), set-mark numbers.
- **Page title** (700, 1.9rem, 1.1, balanced wrap): the `h1` of every other screen.
- **Title** (700, 1.06rem, 1.3): section headings ("Your card", "Log today"); 1.3rem inside the stop block.
- **Body** (400, 16px, 1.5, tabular figures): running text; secondary sizes .84-.97rem.
- **Label** (600, .875rem, Faded Print): field labels and the right-hand note in a section header, in sentence case.

### Named Rules
**The Condensed Numbers Rule.** Any number the owner reads as a result (day count, weight, reps, effort, stats) sets in the condensed face at 700-800. Words stay in the system sans.

**The Sentence Case Rule.** Headings and labels are sentence case at normal tracking. The only capitals in the system are the words around the rim of the finish stamp, because that is what a rubber stamp carries.

## Layout

One centred column, `max-width: 480px`, with a 20px gutter, safe-area insets top and bottom, and bottom padding that clears the tab bar (inset + 110px). Sections stack 28px apart; each section is a header row (title left, note right, baseline-aligned) over its content at 12px. Stacks use 14px, chips 8px, the card grid 6px by 4px.

There are no breakpoints: on desktop the column simply centres on the stock. Two-up content uses equal columns (14px gap). Full-screen modes (set mode, finish, celebration, first run, sign-in) drop the tab bar and fill `100dvh`; their main action sits in a sticky dock at thumb height.

## Elevation & Depth

Flat print. Depth is conveyed by rules and by the paper itself; nothing on the card casts a shadow. Two surfaces are lifted off the card because they are separate pieces of paper: the Log today sheet and the sign-in card. The sticky go button in a workout dock carries a short lift because it floats over scrolling content.

### Shadow Vocabulary
- **Lift** (`--lift`; light `0 1px 0 rgba(19,41,75,.05), 0 14px 30px -18px rgba(19,41,75,.35)`, dark `0 14px 30px -16px rgba(0,0,0,.7)`): the sign-in card.
- **Sheet** (`box-shadow: 0 -10px 40px -10px rgba(0,0,0,.35)` over a `rgba(13,21,36,.42)` backdrop): the Log today sheet.
- **Dock lift** (`box-shadow: 0 12px 28px -10px rgba(19,41,75,.55)`): the go button inside a sticky dock.
- **Layers:** dock 2, tab bar 3, busy hairline 6, toast 7.

### Named Rules
**The Printed Rule Rule.** A group is bounded by a 1.5px print rule above and below (`border-block`) with 1px hairlines between its rows. Never wrap content in a shadowed or tinted card.

**The Two Raised Surfaces Rule.** Only the Log today sheet and the sign-in card are raised. Anything else that wants elevation is printed on the card instead.

## Shapes

Two geometries carry meaning: the circle and the square. Stamps, ticks, set marks, stepper buttons and dots are always round. The stop block, the inline stop message, notices, rows and inputs are square-cornered. Everything operational sits between: buttons and thumbnails 10px, go buttons, demos and pencil notes 12px, the 3D stage and set-mode photo 14px, the sign-in card 16px, the sheet's top corners 20px, chips, the segmented control and the toast full pills. Today's cell on the card is a 10px rounded square outline in 2px print, the one rounded square that is not a control.

Perforation lines are rows of 1px Edge dots every 8px at 55% opacity, drawn between consecutive sections and wherever a part of the card tears off.

### Named Rules
**The Round Stamp, Square Stop Rule.** Stamps are always round; stop messages are always square. Never round a stop block or square a stamp.

## Components

### Buttons
Printed boxes until pressed; the main action is solid print.
- **Shape:** 10px corners, 44px tall, 0 18px padding, 1.5px Edge border, 650 weight.
- **Primary:** Prussian Print fill, on-print text.
- **Go:** full-width, 56px, 12px corners, 1.05rem; the one main action per screen, at thumb height.
- **Quiet / Back / Link:** borderless; Link underlines 1.5px in Edge, offset 5px.
- **States:** press scales to .97 with the `--out` ease; focus shows a 2.5px Vermilion ring offset 3px; disabled is 40% opacity.
- **Destructive actions ask twice:** the first tap replaces the label with a plain statement ("Tap again to sign out") that resets after 4 seconds. Reversible deletes act at once and offer Undo in the toast.

### Chips
- **Style:** 44px pills, 1.5px Edge border, Print text at .92rem/600.
- **State:** `aria-pressed` fills with Print and inverts the text. The same pattern drives choice pairs, the segmented control, first-run options (square rows, 72px) and the 1-10 effort cells (52px, 10px corners, condensed numerals).
- **Warning signs:** a separate chip group outlined in Crimson; picking one fills it Crimson and shows the inline stop message at once.

### Rows (the card's back)
Grouped rows read like the printed back of a card: Log today, settings, plan days, lists.
- **Rowlink:** 56px min, label left in 600, value right in Faded Print, a 12px chevron in Pale Print; pressed rows tint with `fill`. A checked option shows a print checkmark instead of a value.
- **Rowline / list:** 52px label-value lines; switches are whole-row labels.
- **Fold:** collapsible plan and meal days rotate the chevron and reveal content inset 2px.
- Edits save as you go; a changed value keeps a small Graphite dot until seen.

### Inputs / Fields
- **Style:** no box; transparent with a 1.5px Edge bottom rule, 1.05rem/500 text, square corners, Vermilion caret. Labels sit above in the Label style.
- **Focus:** the bottom rule turns Vermilion. No glow.
- **Selects:** a masked chevron in Pale Print.

### Navigation
A fixed bottom tab bar: stock at 90% with a 16px backdrop blur and a hairline top rule. Five tabs (Today, Train, Body, Food, You), each a drawn 24px stroke icon (1.8 stroke, round caps) over a .75rem/700 label in Pale Print. The current tab turns Print and its icon strokes thicken to 2.2. The bar keeps its own view-transition name so it never slides with the page. Sub-pages open with a back button naming where they came from.

### Notes and messages
- **Pencil note:** Claude's voice. Graphite on a graphite wash, 12px corners, 14px 16px padding, a bold print title, a wavy hand-ruled underline on the byline; long reviews clamp to four lines until opened.
- **Notice:** caution in print ink. A 1.5px print outline, square corners, never a fill.
- **Stop block:** first on the page under the greeting, solid Crimson, square, 20px padding, a 1.3rem title, white text and an outlined white button that asks twice before clearing. It stays across days until acknowledged. When it shows, the anchor collapses to one muted line and no stamp or win line appears.
- **Inline stop:** a 2px Crimson outline with Crimson text, square, on the finish screen and Train.

### Stamp (signature)
A round SVG mark in Vermilion, passed through the shared `#ink` filter (fractal-noise speckle plus a 2.4px displacement) so every stamp has grain and an uneven edge. Each stamp leans between -12 and +12 degrees, seeded by its day or set, so the card looks hand-stamped. **Ringed** (double ring and a checkmark) means checked in or a set done; **solid** (filled disc, knocked-out inner ring and checkmark in Sheet) means trained or an exercise done. The finish stamp is 150px with the words "WORKOUT DONE · date · ALL FOR ONE" around its rim at -9 degrees. A fresh stamp lands: from 1.6x scale and 3px blur to rest in .55s on the `--spring` curve.

### Stamp Card (signature)
Four weeks by seven days, Monday first, between two 1.5px print rules. Past empty days are 1.5px dashed hairline rings with a condensed numeral in Pale Print; future days are blank; today is a 2px print rounded-square outline. A footer line gives the streak and the legend ("Ringed: checked in · Solid: trained").

### Anchor
Today's one job between print rules: the workout name in the Headline style, a meta line, and the go button. When done it shows the solid stamp at 76px to the right. Rest days offer a link-style bonus session.

### Set mode (signature)
One exercise, full screen: a 16:9 demo (the list thumbnail morphs into it as the `hero` view transition), the condensed name with a solid stamp once done, a row of 48px dashed set marks that are stamped one by one, steppers (56px round minus and plus around a 1.9rem condensed value, between print rules), a "How to do it" fold, and a sticky dock whose go button names the next set.

### Log today sheet
A native `dialog` that slides up from the bottom in .38s on `--out`: Sheet paper, 20px top corners, a 40px grab bar, max 92dvh. The toast moves inside it while it is open.

### Toast
A Print pill with on-print text, .92rem/600, rising 16px near the thumb (inset + 84px); on workout screens and inside the sheet it drops from the top instead. Failed saves reuse the same print pill prefixed "Not saved." and stay 5 seconds; with Undo it carries a translucent pill button and stays 6.

### Body figure
Pre-drawn pencil figures (`public/figures.js`), nine per sex, picked by body fat and build, shown front, side and back in a swipeable strip printed on a pale insert (#e9eef2) between print rules in both themes, because the drawings are pencil on white paper and are multiplied onto it. Now and Goal are separate views; Goal adds the goal stats, the projection line and the goal-shape sliders.

### Busy hairline
A 2px bar across the top edge that appears only after a request has taken 250ms.

## Do's and Don'ts

### Do:
- **Do** keep vermilion for what the owner did or is doing: stamps, ticks, set marks, their data points, focus ring and caret.
- **Do** bound groups with 1.5px print rules above and below and 1px hairlines between rows, and separate sections with perforation lines.
- **Do** make every stamp round, give it a per-day lean and pass it through the `#ink` filter.
- **Do** set results in the condensed numeral face at 700-800 with tabular figures.
- **Do** pair every new colour with a `-dark` counterpart under `prefers-color-scheme: dark`.
- **Do** make every target at least 44px; main actions are 52-56px because the app is used mid-set.
- **Do** keep motion felt, not seen: .32s push and pop view transitions, the .4s hero morph into set mode, the .55s spring stamp landing, the .38s sheet slide, and none of it under `prefers-reduced-motion`.
- **Do** ask twice before anything that cannot be undone, and offer Undo for anything that can.

### Don't:
- **Don't** use crimson for anything but stop messages and the Warning signs chips; network errors, failed saves and caution stay in print ink.
- **Don't** round a stop block, soften it into a notice, or show a stamp or win line while one is open.
- **Don't** wrap content in shadowed or tinted cards; only the Log today sheet and the sign-in card are raised.
- **Don't** use vermilion for labels, plan status, loading or decoration.
- **Don't** add uppercase tracked labels or kickers above headings; headings are sentence case.
- **Don't** load web fonts or add dependencies; the system sans and the condensed stack are the faces.
- **Don't** box inputs; a field is a single bottom rule.
- **Don't** widen the column beyond 480px or add a desktop multi-column layout.
