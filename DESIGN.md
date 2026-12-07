---
name: New Tolet
description: Find homes smartly. A Bangladeshi rental marketplace printed in the colours of its own promo cover.
colors:
  brand: "#1c7972"
  brand-hover: "#16635d"
  brand-pressed: "#114f4a"
  brand-soft: "#e5f2f0"
  teal-deep: "#14605a"
  teal-night: "#0f4f4a"
  slate-teal: "#3c6e7c"
  ink: "#13283f"
  gold-300: "#f2c75c"
  gold-400: "#e8b84a"
  marigold-500: "#d6a53a"
  marigold-700: "#7a5a10"
  marigold-soft: "#fbf3df"
  danger: "#bf3622"
  danger-soft: "#fbeae6"
  success: "#15803d"
  success-soft: "#e8f5ec"
  canvas: "#f3f8fa"
  surface: "#ffffff"
  surface-muted: "#eaf3f4"
  line: "#dfe9ec"
  muted: "#4f6470"
  subtle: "#61737c"
  band-muted: "#cfe8e4"
  night-bg: "#0c1a22"
  night-surface: "#10232c"
  night-surface-muted: "#16303b"
  night-line: "#25414b"
  night-accent: "#5fbfb3"
  night-chrome: "#08141b"
typography:
  display:
    fontFamily: "Poppins, Hind Siliguri, ui-sans-serif, system-ui, sans-serif"
    fontSize: "3rem"
    fontWeight: 700
    lineHeight: 1
    letterSpacing: "-0.02em"
    fontFeature: "tnum"
  headline:
    fontFamily: "Poppins, Hind Siliguri, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 700
    lineHeight: 1.33
    letterSpacing: "-0.025em"
  title:
    fontFamily: "Poppins, Hind Siliguri, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.125rem"
    fontWeight: 600
    lineHeight: 1.55
  body:
    fontFamily: "Poppins, Hind Siliguri, ui-sans-serif, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: "24px"
  label:
    fontFamily: "Poppins, Hind Siliguri, ui-sans-serif, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 500
    lineHeight: "20px"
rounded:
  chip: "8px"
  input: "12px"
  button: "12px"
  card: "16px"
  panel: "24px"
  pill: "999px"
spacing:
  xs: "8px"
  sm: "12px"
  md: "16px"
  lg: "20px"
  xl: "24px"
  2xl: "28px"
components:
  button-primary:
    backgroundColor: "{colors.brand}"
    textColor: "{colors.surface}"
    rounded: "{rounded.button}"
    padding: "8px 18px"
    height: "44px"
  button-primary-hover:
    backgroundColor: "{colors.brand-hover}"
  button-primary-active:
    backgroundColor: "{colors.brand-pressed}"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.button}"
    padding: "8px 18px"
    height: "44px"
  button-secondary-hover:
    backgroundColor: "{colors.brand-soft}"
    textColor: "{colors.brand-pressed}"
  button-gold:
    backgroundColor: "{colors.gold-400}"
    textColor: "{colors.ink}"
    rounded: "{rounded.button}"
    padding: "10px 22px"
    height: "48px"
  button-gold-hover:
    backgroundColor: "{colors.gold-300}"
  button-danger:
    backgroundColor: "{colors.danger}"
    textColor: "{colors.surface}"
    rounded: "{rounded.button}"
    padding: "8px 18px"
    height: "44px"
  chip:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    padding: "6px 15px"
    height: "40px"
  chip-selected:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.surface}"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.input}"
    padding: "10px 14px"
    height: "44px"
  card:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.card}"
    padding: "20px"
  band:
    backgroundColor: "{colors.teal-deep}"
    textColor: "{colors.surface}"
    rounded: "{rounded.panel}"
    padding: "28px"
  band-figure:
    textColor: "{colors.gold-300}"
    typography: "{typography.display}"
  flag-red:
    backgroundColor: "{colors.danger}"
    textColor: "{colors.surface}"
    rounded: "{rounded.pill}"
    padding: "2px 8px"
  flag-gold:
    backgroundColor: "{colors.gold-300}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    padding: "2px 8px"
  chrome:
    backgroundColor: "{colors.ink}"
    textColor: "#e6eef1"
  note:
    backgroundColor: "{colors.brand-soft}"
    textColor: "{colors.ink}"
    rounded: "{rounded.input}"
    padding: "12px 16px"
---

# Design System: New Tolet

## Overview

**Creative North Star: "The Cover as Control Room"**

The system is the owner's promo cover photo carried into every surface: logo teal fields, a deep navy strip, a gold offer number, an offer red, and a cool white ground crossed by fine wave lines. On the public site it is a calm teal-on-cool-white marketplace. On the operator surfaces (admin panel and field-agent portal) it becomes a control room: the number that needs action is printed the way the cover prints its offer, large and in gold on a deep-teal band, with navy chrome framing the work.

Density is operational, not editorial. Admin screens are desktop-wide and pack a band, a totals strip and report cards into one scroll; the agent portal is a single phone column with 48px targets, Bangla first. Depth is quiet and ink-tinted; colour does the talking, and every colour carries exactly one meaning so an operator reads state without reading labels. Dark mode is admin-controlled and stays inside the world: a teal-tinted night, never a neutral slate.

The world refuses the category default of four equal white KPI cards in a row. Work waiting is one band; totals sit beneath it in a single divided strip.

**Key Characteristics:**
- Deep-teal bands with one fine white wave line along the foot, carrying gold action numerals.
- Navy ink chrome (admin sidebar, agent header) as the cover's bottom strip.
- One meaning per colour: teal = interactive, gold = action count or approaching deadline, red = missed/failed/at-risk only.
- Tabular figures on every number; taka (৳) amounts never ambiguous.
- Poppins for Latin, Hind Siliguri leading in Bangla.
- Full tinted borders and whole-card tints; never a stripe down one side.

## Colors

A cover-sampled palette: logo teal as the working colour, navy as ink and chrome, gold and red as rationed signals on a cool white ground.

### Primary
- **Logo Teal** (brand): every interactive fill, link, focus ring and selected control; the 50–900 primary scale is ramped from it. Hover deepens to Shaded Teal (brand-hover), press to Pressed Teal (brand-pressed).
- **Deep Band Teal** (teal-deep): the hero band field on operator surfaces. Never used for small controls.
- **Night Teal** (teal-night): the secondary column inside a band (the admin "Today" panel at 70% opacity).
- **Mist Teal** (band-muted): secondary text and hairline rules inside a band; band text is tinted from the teal, never grey.

### Secondary
- **Cover Gold** (gold-300): the action numeral on a band, the approaching-deadline flag, the band focus outline, and text selection.
- **Offer Gold** (gold-400): the gold action button fill (navy label, 8:1).
- **Marigold** (marigold-500 / marigold-700 / marigold-soft): promoted badges, pending/warning status, the peak bar in a report, and the warning tint of a stat card.

### Tertiary
- **Offer Red** (danger): overdue queues, missed deadlines, strikes, low trust, frozen balances, negative money and failed payments. Danger Soft tints an at-risk card whole.
- **Status Green** (success): confirmed status only, and upward trend text.

### Neutral
- **Navy Ink** (ink): headings, prices, primary text, selected chips, and the chrome surface.
- **Cool White** (canvas): the page ground.
- **Surface White** (surface) and **Mist Surface** (surface-muted): cards and recessed areas.
- **Hairline** (line): every border and divider.
- **Slate Teal Grey** (muted) and **Quiet Grey** (subtle): secondary and tertiary text.
- **Night set** (night-bg, night-surface, night-surface-muted, night-line, night-accent, night-chrome): the dark theme, applied by `html[data-theme='dark']`. Teal text lifts to night-accent on night surfaces; danger text lifts to #ff8a73; marigold text to gold-300.

### Named Rules
**The Gold Means Act Rule.** Gold numerals are reserved for counts that need action (queues to review, open leads). Money totals, even as a band's headline, print in white. Gold elsewhere is a flag for an approaching deadline or the one action button.

**The Red Is Earned Rule.** Offer red appears only for overdue, missed, strikes, low trust, negative, frozen or failed. A deadline not yet missed is gold, not red. A clear queue says "Queue clear" in mist, never green.

**The Teal Night Rule.** Dark mode is a teal-tinted night drawn from the cover's navy strip. No neutral blue-slate or pure black surfaces.

## Typography

**Display Font:** Poppins (with Hind Siliguri, ui-sans-serif)
**Body Font:** Poppins (with Hind Siliguri, ui-sans-serif)
**Bangla:** Hind Siliguri leads the stack under `html[lang='bn']`, so mixed Latin/Bangla lines share one baseline.

**Character:** One geometric sans in four weights (400, 500, 600, 700), carried by weight and size rather than a second family. Bangla is first-class: body line-height rises to 1.6 and all tracking collapses to 0.02em.

### Hierarchy
- **Display** (700, 48px on admin / 60px on agent phone, line-height 1, -0.02em, tabular): band figures only, the action numeral or the band's headline money.
- **Headline** (700, 24px, tight): the band heading ("Needs action now").
- **Title** (600, 18px): card headings.
- **Body** (400, 15px / 24px): running text, table cells at 14px / 20px.
- **Label** (500, 13px / 20px): metric labels, help, captions. Form labels use 600 at 13px / 18px. Table headers are the one uppercase use (600, 12px, 0.04em).

### Named Rules
**The Tabular Figures Rule.** Every number (counts, money, IDs, dates in lists) sets in tabular figures so columns and refreshes never jitter.

**The No Eyebrow Rule.** Headings stand alone. No small uppercase label sits above a heading; context goes in a muted line below it.

## Layout

Content widths share one shell: 1280px cap with `clamp(1rem, 3.5vw, 2rem)` gutters; 720px for narrow forms. The admin panel is a 272px sidebar (300px at xl) beside content that stacks in 24px gaps: the band (a two-column grid with a 19rem side column at xl), the totals strip (2 columns, 4 at lg), then a 1.6fr / 1fr card row. Band padding is 20px, rising to 28px from sm; cards pad 20px, 24px from sm. The agent portal is one phone column at 390px with 12–20px rhythm. Below 640px the public site reserves space for a fixed bottom navigation. On coarse pointers every button and chip grows to 44px.

## Elevation & Depth

Nearly flat, with ink-tinted shadows that only separate layers. Cards sit on a single hairline plus a 1px shadow; hover lifts to the raised shadow; overlays and drawers take the overlay shadow. The band is the one element that carries a deliberate drop, a soft navy shadow that seats it like a printed cover. In dark mode all shadows collapse to one deep shadow.

### Shadow Vocabulary
- **Card** (`0 1px 2px rgba(19, 40, 63, 0.06)`): resting cards, panels.
- **Raised** (`0 4px 12px rgba(19, 40, 63, 0.08)`): interactive card hover.
- **Overlay** (`0 16px 40px rgba(19, 40, 63, 0.14)`): dialogs, mobile drawer.
- **Band** (`0 10px 30px -12px rgba(19, 40, 63, 0.45)`): the teal band.
- **Gold lift** (`0 4px 14px -6px rgba(11, 26, 43, 0.55)`): the gold action button only.

### Named Rules
**The Flat Until Touched Rule.** Surfaces rest flat; the raised shadow appears only on hover of an interactive card.

## Shapes

One radius scale: chips and small controls 8px, fields and buttons 12px, cards and band cells 16px, bands, panels and dialogs 24px, pills 999px for badges, flags, chips and icon buttons. Borders are 1px hairlines everywhere. Status is shown by tinting the whole border and fill of a container, never by a thick edge on one side. The band's only ornament is three stacked white wave strokes (16%, 10%, 6% opacity) along its bottom 72px.

## Components

### Buttons
- **Shape:** gently rounded (12px), 44px tall (36px small, 48px large), 600 weight.
- **Primary:** logo teal fill, white label; hover shaded teal; press pressed teal; press scales to 0.98.
- **Secondary:** white with hairline border and ink label; hover tints brand-soft with a teal border.
- **Ghost:** transparent ink; hover brand-soft.
- **Gold:** offer gold fill, navy label fixed in both themes, gold lift shadow; the one primary action inside a band ("Open my leads", withdraw).
- **On band:** transparent with a 45% white hairline; the quiet secondary action on a band or navy chrome.
- **Danger / danger outline:** offer red fill, or red hairline on white for reversible destructive actions.
- **Focus:** a 4px teal ring (`--site-ring`), never an outline doubled.

### Chips
- **Style:** pill, 40px tall, white with hairline, ink 14px/500.
- **State:** hover teal border and pressed-teal text; selected (`aria-pressed`) fills navy ink with white text.

### Cards / Containers
- **Corner Style:** 16px.
- **Background:** surface white on cool-white canvas.
- **Shadow Strategy:** card shadow at rest, raised on hover (see Elevation).
- **Border:** 1px hairline; at-risk cards tint whole (danger-soft fill, 40–50% red border), warning cards marigold-soft with 60% marigold border.
- **Internal Padding:** 20px, 24px from sm.

### Inputs / Fields
- **Style:** 44px, 12px radius, white fill, slate hairline, 15px text.
- **Focus:** teal border plus the 4px teal ring.
- **Error / Disabled:** red border when `aria-invalid`; disabled uses mist surface and subtle text.

### Navigation
- **Admin sidebar:** navy chrome rail (night-chrome in dark mode), 272/300px, sticky; on mobile a 300px drawer over a 45% ink scrim. Its secondary actions use the on-band button.
- **Agent header:** navy chrome bar over the phone column.

### Needs-Action Band (signature)
The deep-teal band that opens every operator home. A white headline, a mist subline, then a grid of queue cells: each cell is a 16px-radius link with a 48px gold numeral, a white label with a small arrow, and either a red flag ("overdue") or a mist calm line ("Queue clear"). Cells hover to 8% white and focus with a gold outline. A night-teal side column holds today's figures in white. On the agent portal the same band holds the open-leads count at 60px gold, pool and done counts behind a mist rule, a gold or red respond-by flag, and a full-width gold button.

### Section Band
The one-row version of the Needs-Action Band that opens every admin section that is a work queue (any sidebar item with a count). A 36px figure, gold when above zero and white at zero, then a white label and a mist line. It reads the same counts as the sidebar badges; a count that could not be read shows a dash and "Not counted", never 0. Sections that are not queues (Analytics, Users, Settings, Audit log) have no band. A tab that holds the action queue shows its count as a gold badge when above zero.

### Totals Strip
A single bordered card divided into 2–4 cells by hairlines, each with a label, a 24px bold tabular figure and an optional subtle meta line. Secondary numbers live here, never in separate cards.

### Stat Card
A neutral metric card with label, figure and optional icon disc and trend. Tone tints the whole card (warning marigold, danger red, success green) and its icon disc; trend is always icon plus text, never colour alone. Sizes: compact (24px figure) and default (30px).

### Flags
Small pills (12px/600). Red flag: offer red, white text, for overdue or failed. Gold flag: cover gold, navy text, for a deadline approaching.

## Do's and Don'ts

### Do:
- **Do** print the number that needs action as a 48px+ gold tabular figure on a deep-teal band, and make it link to its queue.
- **Do** keep money totals white on a band and ink on a card; gold is for action counts.
- **Do** use offer red only for overdue, missed, strikes, low trust, frozen, negative or failed; use the gold flag for a deadline still ahead.
- **Do** tint a whole card or note (full 1px tinted border plus soft fill) to show status.
- **Do** set every number in tabular figures and every taka amount with ৳.
- **Do** let Hind Siliguri lead in Bangla and keep agent targets at 48px.
- **Do** verify dark mode through `html[data-theme='dark']`, with teal-tinted night surfaces and lifted teal, red and gold text.

### Don't:
- **Don't** lay out a row of four equal white KPI cards as the dashboard hero.
- **Don't** put a coloured stripe down one side of a card, note, alert or list item.
- **Don't** place an eyebrow or kicker label above a heading.
- **Don't** use gold for decoration, money totals or success.
- **Don't** use red for a deadline that has not yet passed, or green for an empty queue.
- **Don't** introduce neutral slate or pure black dark surfaces, or daisyUI's prefers-dark theme.
- **Don't** reintroduce the retired blue (#1E73B8) anywhere, including raster assets.
