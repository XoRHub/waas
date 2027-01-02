---
version: alpha
name: WaaS
description: Self-hosted workspaces on Kubernetes, by XoRHub. Calm, clear and technical without showing off.

colors:
  # Brand
  primary: "#1D6B4A"
  on-primary: "#FFFFFF"
  tint: "#D6F0DD"
  on-tint: "#25212E"
  accent: "#F7B500"
  # Surfaces and text, light theme
  canvas: "#FFFFFF"
  surface: "#FFFFFF"
  soft: "#F2F6F3"
  ink: "#12301F"
  muted: "#55645B"
  line: "#E0E7E2"
  line-strong: "#84938A"
  focus: "#12301F"
  danger: "#B3261E"
  # Workspace states: background, text, square
  ok-bg: "#DDF3E5"
  ok-fg: "#14572F"
  ok: "#2FAE63"
  wait-bg: "#FFEDBB"
  wait-fg: "#6B4A00"
  wait: "#E09A00"
  pause-bg: "#DCE9FB"
  pause-fg: "#1F4A86"
  pause: "#4C8DE0"
  stop-bg: "#E8E5ED"
  stop-fg: "#4A4556"
  stop: "#8A8496"
  error-bg: "#FBDDD8"
  error-fg: "#8E1F17"
  error: "#D3392B"
  # The screen drawn on a card
  frame: "#25212E"
  glass: "#FFFFFF"
  notice: "#FFD45C"
  alert: "#B3261E"
  # Quota gauges: under 60 %, from 60 %, from 85 %, full
  quota-1: "#2FAE63"
  quota-2: "#E9B000"
  quota-3: "#E8720C"
  quota-4: "#C5291C"
  quota-others: "#B4ABC9"
  # Dark theme. A role that is not listed keeps its light value.
  dark:
    primary: "#8FE3B8"
    on-primary: "#25212E"
    canvas: "#1E1B26"
    surface: "#2A2633"
    soft: "#373242"
    ink: "#F7F5FA"
    muted: "#B8B2C6"
    line: "#3D3849"
    line-strong: "#857F93"
    focus: "#F7F5FA"
    danger: "#FF9D8F"
    ok-bg: "#1F4231"
    ok-fg: "#9BE8BB"
    wait-bg: "#4A3A14"
    wait-fg: "#FFD978"
    pause-bg: "#22395C"
    pause-fg: "#A9CCFB"
    stop-bg: "#403B4D"
    stop-fg: "#CFC9DA"
    error-bg: "#55251F"
    error-fg: "#FFB4A8"
    quota-4: "#F0695C"
    quota-others: "#7C7196"

typography:
  page-title:
    fontFamily: Atkinson Hyperlegible Next
    fontSize: 36px # portal from md; 30px on narrow screens, admin and sign-in
    fontWeight: 700
  form-title:
    fontFamily: Atkinson Hyperlegible Next
    fontSize: 26px
    fontWeight: 700
  card-title:
    fontFamily: Atkinson Hyperlegible Next
    fontSize: 19px
    fontWeight: 700
  step-title:
    fontFamily: Atkinson Hyperlegible Next
    fontSize: 18px
    fontWeight: 700
  section-title:
    fontFamily: Atkinson Hyperlegible Next
    fontSize: 17px
    fontWeight: 700
  category-title:
    fontFamily: Atkinson Hyperlegible Next
    fontSize: 15px
    fontWeight: 700
  menu:
    fontFamily: Atkinson Hyperlegible Next
    fontSize: 17px
    fontWeight: 500
  button-main:
    fontFamily: Atkinson Hyperlegible Next
    fontSize: 17px # also a card's main button
    fontWeight: 400
  button:
    fontFamily: Atkinson Hyperlegible Next
    fontSize: 15px
    fontWeight: 400
  label:
    fontFamily: Atkinson Hyperlegible Next
    fontSize: 15px
    fontWeight: 600
  field:
    fontFamily: Atkinson Hyperlegible Next
    fontSize: 15px
    fontWeight: 400
  hint:
    fontFamily: Atkinson Hyperlegible Next
    fontSize: 13.5px
    fontWeight: 400
  state:
    fontFamily: Atkinson Hyperlegible Next
    fontSize: 14.5px
    fontWeight: 600
  state-dense: # a state outside a card
    fontFamily: Atkinson Hyperlegible Next
    fontSize: 13.5px
    fontWeight: 600
  technical:
    fontFamily: Atkinson Hyperlegible Mono
    fontSize: 13.5px # option names; 13px on a card
    fontWeight: 400

rounded:
  chip: 5px
  button: 6px
  control: 6px
  card: 10px
  menu: 12px

spacing:
  xs: 4px
  sm: 8px
  md: 12px
  lg: 20px
  xl: 36px

motion:
  page-out:
    duration: 130ms
    timingFunction: cubic-bezier(0.2, 0, 0.1, 1)
  page-in:
    duration: 260ms
    delay: 80ms
    timingFunction: cubic-bezier(0.2, 0, 0.1, 1)
  open-desktop:
    duration: 340ms
    timingFunction: cubic-bezier(0.3, 0, 0.1, 1)
  reveal-desktop:
    duration: 720ms
    timingFunction: cubic-bezier(0.62, 0, 0.12, 1)
  split-pane:
    duration: 420ms
    timingFunction: cubic-bezier(0.3, 0, 0.1, 1)

components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.button}"
    rounded: "{rounded.button}"
  button-primary-dark:
    backgroundColor: "{colors.dark.primary}"
    textColor: "{colors.dark.on-primary}"
  button-outline:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.button}"
    rounded: "{rounded.button}"
  field:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.field}"
    rounded: "{rounded.control}"
  hint:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.muted}"
    typography: "{typography.hint}"
  card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.card}"
  card-dark:
    backgroundColor: "{colors.dark.surface}"
    textColor: "{colors.dark.ink}"
  menu:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.menu}"
    rounded: "{rounded.menu}"
  protocol-badge:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.surface}"
    rounded: "{rounded.chip}"
  state-ok:
    backgroundColor: "{colors.ok-bg}"
    textColor: "{colors.ok-fg}"
    typography: "{typography.state}"
    rounded: "{rounded.chip}"
  state-wait:
    backgroundColor: "{colors.wait-bg}"
    textColor: "{colors.wait-fg}"
    rounded: "{rounded.chip}"
  state-pause:
    backgroundColor: "{colors.pause-bg}"
    textColor: "{colors.pause-fg}"
    rounded: "{rounded.chip}"
  state-stop:
    backgroundColor: "{colors.stop-bg}"
    textColor: "{colors.stop-fg}"
    rounded: "{rounded.chip}"
  state-error:
    backgroundColor: "{colors.error-bg}"
    textColor: "{colors.error-fg}"
    rounded: "{rounded.chip}"
---

# WaaS design

What makes something look like WaaS: the portal, the documentation website, a
slide, a screenshot. In the portal, the code decides:
`frontend/src/tokens.css` holds the live values of the colors, corners and
shadows, `frontend/src/index.css` the shared pieces and the motion. Change a
value there and here in the same PR.

## Overview

WaaS gives people a desktop in their browser. Two audiences share one
interface: someone who only wants to open a desktop, and an administrator who
knows Kubernetes. It has to be obvious to the first and precise for the second.

- **Calm.** One thing to do first on each screen. Room around it.
- **Modern, never futuristic.** No neon, no glow, no terminal costume.
- **Honest.** A state, a limit or a loss of data is said in plain words, before
  it happens.

### Logos

The WaaS mark is a W made of two strokes that cross; the crossing is gold. The
XoRHub mark is two interlocked corners, an exclusive or: one side ink (white on
a dark surface), the other gold.

| Use | File in `frontend/public/logos/` |
|---|---|
| WaaS on a light surface, on a dark one | `waas-light.svg`, `waas-dark.svg` |
| Browser tab, app icon | `waas-favicon.svg`, `waas-favicon.ico` |
| WaaS inside the XoRHub mark (footer) | `xorhub-waas-light.svg`, `xorhub-waas-dark.svg` |

- Two colors only: Ink `#12301F` or white for the shape, Gold `#F7B500` for the
  crossing and the second corner. The gold is the same in both themes.
- Keep free space around a logo equal to half its height, and the WaaS wordmark
  at least 24px high.
- Never redraw, stretch, tilt, outline or recolor a logo, and never put a
  shadow on it.
- Write the names **WaaS** and **XoRHub**, with these capitals.

### What an administrator may change

The appearance screen replaces the product name, the WaaS logo and its height,
the browser icon, the corner style, the wallpaper, the sign-in page, the footer
links, an announcement banner and colors. It has pickers for `primary`, the
secondary `tint` and the page background `canvas` (light theme only), and
derives the text and line tones. The API accepts `primary`, `on-primary`,
`tint`, `on-tint`, `accent`, `canvas`, `surface`, `soft`, `ink`, `muted`,
`line`, `line-strong`, `focus`.

Two things are not theirs to change:

- the state, danger and quota colors, which carry meaning;
- the footer mark **WaaS par XoRHub** (**WaaS by XoRHub** in English), which is
  always visible on the pages that have a footer, and has no setting.

## Colors

A deep forest green for what one acts on, a soft green for what surrounds it, a
single gold for the signature. Greens lean to the natural side, never mint neon.

- **Forest (`#1D6B4A`):** main buttons, links in a form, the active tab. In the
  dark theme it becomes **Mint (`#8FE3B8`)** with dark text on it.
- **Soft green (`#D6F0DD`):** the stage of a card, a passed step, an avatar.
- **Gold (`#F7B500`):** logos, the ribbon of the wallpaper, the flask of an
  experimental protocol on a dark badge. It is a signature, not a button color.
- **Ink (`#12301F`):** text. A green so dark it reads as black. Never use pure
  black for text (the portal falls back to it only on an admin color where
  nothing else reads); it sits behind a live desktop, in a dialog veil, in the
  dark theme's shadows and in some others (`shadow-lg`).
- **Aubergine (`#25212E`):** the frame of the drawn screens, and the family of
  the dark theme. The dark theme is aubergine, not black and not green.

Gold on white is only 1.8 to 1: never text, nor an icon that carries meaning on
its own. Gold works on Ink (7.9) and on Aubergine (8.7).

### States

A state is always a word next to a small square of its color, never a color
alone.

| State | Color | When |
|---|---|---|
| Ready | `ok`, green | It can be opened |
| Pending, preparing, pausing, resuming | `wait`, amber, the square pulses | On its way to another state |
| Paused | `pause`, blue | Someone paused it, or it was left idle |
| Stopped | `stop`, grey violet | Its schedule stopped it |
| Unavailable | `error`, red | It needs attention |

A desktop being deleted uses `stop`.

Blue means "paused" and nothing else. Red means an error, a full quota (in a
form, an exceeded one) or data about to be lost.

### In the code

Use the semantic utilities: `bg-surface`, `text-muted`, `border-line`,
`bg-primary`. Never a raw palette class (`slate-400`, `blue-600`) or a
hexadecimal value in a component: they would not follow the dark theme nor the
colors an administrator picks.

## Typography

**Atkinson Hyperlegible Next**, drawn for legibility, for everything.
**Atkinson Hyperlegible Mono** only for what is typed or copied as is:
identifiers, addresses, image references, protocol options, sizes on a card.
Both are self-hosted, under the OFL; nothing is loaded from a font service.

- Hierarchy comes from size and weight, not from color or capitals.
- Nothing under 12px. Help under a field is `hint`, 13.5px.
- On a touch screen a field is at least 16px, or iOS zooms in.
- Sentence case everywhere. No capitals, no letter spacing, except a `LIVE` chip.

## Layout

- **Top bar**, then the page on the wallpaper, then the footer. The bar and the
  footer stay in view, except on a very short window.
- A list of workspaces sits on the wallpaper. Anything one reads or fills in
  sits on a white panel.
- A form is one setting per line: name on the left, control on the right, help
  under the control. Narrow screens stack them.
- Blocks are told apart by a thin `line` rule above a title, not by boxes inside
  boxes.
- A creation goes step by step, numbered because it is a sequence; a passed step
  is ticked and can be reopened. Editing uses tabs.
- Everything works at 390px wide without scrolling sideways, and on a touch screen
  the main controls (buttons, fields, tabs, menus) are at least 44px high.

## Elevation & Depth

Depth is light and has a meaning: what can be opened stands out.

- A card that can be opened has the soft shadow (`shadow-card`, green-tinted in
  the light theme), a little deeper on hover. One whose desktop is down (paused,
  stopped, unavailable, being deleted) has `shadow-card-idle`, flatter in the
  light theme.
- The stage of a card fades into the card below it. No band, no hard edge.
- No glass effect, no blur, no colored glow. No decorative gradient outside the
  wallpaper and the drawn card; functional ones (a scroll edge, the hatching of
  an exceeded quota) are fine.

## Shapes

Corners are slightly rounded, and smaller on smaller things: chip 5px, button
and field 6px, card 10px, menu 12px. No pill, except a switch and an avatar.

The brand shape is the **diagonal fold**: flat planes of green crossed by one
gold ribbon, as in the wallpaper. Use it for large surfaces (sign-in, cover,
banner), once per surface, never behind a paragraph.

Icons are drawn with a line on a 24px grid, in the text color
(`components/Icon.tsx`). Application logos keep their own colors. On a card or a
row they are grey when the desktop is down (paused, stopped, unavailable, being
deleted). No emoji as an icon.

## Motion & Micro-interaction

Motion shows where something comes from, and where it goes back to.

- **Opening a desktop:** the screen drawn on the card becomes the small loading
  screen, then the desktop fades in at that size and grows. Leaving plays it
  backwards, into the card or the logo of the row.
- **Going into a page:** it slides a few pixels from the right; going back
  slides the other way.
- Only what moves is animated. No entrance effect on load, no decoration loop.
- Animate `transform` and `opacity`, never the size of a desktop. A
  gauge or the session menu handle may change size.
- With `prefers-reduced-motion`, nothing moves.

## Voice & Content Strategy

The portal speaks French and English, and both are written with the same care.
French uses "vous".

- Name things as people see them: "Ouvrir le bureau", not "Connecter la
  session". Kubernetes words stay on the administration side.
- The name of an option of a protocol stays the technical one (`color-depth`),
  in every language.
- A button says what it does, and the message that follows uses the same verb:
  "Supprimer l’espace et ses fichiers", then "Espace et fichiers supprimés".
- An error says what happened, then what to do. No apology, no exclamation mark.
- What cannot be undone is said before the button, with what will be lost.

## Components

- **Buttons:** one `btn-primary` per view. The others are outlined. A page with
  several forms (Profile) has one per form. In a list of
  workspaces, each card that can be opened at once has its own: opening is
  primary, pausing is outlined, and so is the button of a card that is down.
  `btn-destroy`, filled in red, only confirms the loss of data.
- **Workspace card:** the drawn screen carries the logo of the application, and
  a tab with the name of its template. Then the name, the description, the
  state, the size and the protocol. A notice (files to save, update pending)
  lies across the foot of the screen.
- **Protocol badge:** `surface` on `ink` for the protocol in use on a card (the
  default one in admin lists); the others `muted`, on `soft` in admin lists. A
  flask marks an experimental one, gold on the former.
- **Quota gauge:** always with its figures. Green, yellow from 60 %, orange from
  85 %, red when full; in a form, red and hatched only when over.
- **Focus:** a 2px outline, 2px away, on everything the keyboard reaches.

## Do's and Don'ts

- Do start from `tokens.css` and the utilities of `index.css` before writing a
  new style.
- Do check every screen in light, dark, 390px wide, French, English and with
  the keyboard alone.
- Do keep text at 4.5 to 1 against its background, and the edge of a field at
  3 to 1.
- Do hide what someone has no right to, or say why it is locked.
- Don't add a color, a font or a corner size. If one seems to be missing, ask.
- Don't use gold for a button, or blue for anything but "paused".
- Don't say something with color alone.
- Don't copy the look of generated pages: purple gradients, cards in cards,
  capitals above every title, emoji in headings.
- Don't hide, shrink or reword the **WaaS par XoRHub** mark.
