# Visual template: "Nocturne" (and its light twin, "Matinee")

> **Status: P0 built.** `src/constants/videoTheme.ts` holds both templates and the spacing/radius steps;
> `videos.tsx` now reads `vt.*` in 82 places and `theme.*` in none, so the Videos area is on the cool stage
> instead of inheriting the reading theme — including the beige one, which is the thing this existed to fix.
>
> The mechanical parts of the migration table are done as written: `theme.bar` → `surface`, `theme.muted` →
> `muted`, `theme.bg` → `bg`, and the `muted + '55'|'33'|'22'` alpha borders → the real `hairline` token. The
> one place that was inverting the theme for emphasis (the primary button was `text` on the stage, with
> `bg` text) now uses `accent` + `accentInk`, per §9.
>
> Not built: the sheen/posterFade gradients (P1), `expo-linear-gradient` and glass (P2, needs a rebuild),
> the genre→wash map and grain (P3), and the `Settings → Videos appearance` switch — `videoTheme(useLight)`
> exists and is called with the default, so turning Matinee on is one `useState` away. The reader's own
> themes are untouched.

Design instructions only — **no code changed**. The tokens below are final enough to implement, and every
contrast figure in §3 was computed, not eyeballed.

## 0. The diagnosis first

Two separate problems, and they need different fixes:

**Beige is the wrong metaphor for this screen.** `src/constants/readerThemes.ts` has three reading themes —
`paper #FAF7F0`, `sepia/Beige #F1E4C8`, `night #16181D` — and the Videos screen inherits whichever one the
reader picked. Beige is a *paper* colour: it exists so an hour of black type on it doesn't glare. A video
screen is the opposite problem — it is a stage for **posters**, and dark, saturated artwork on a warm beige
field goes muddy and cheap. The artwork loses; the UI wins. That is why it feels off before any pixel is
judged.

**"Any solid colour looks weird" is true, and it is not about the hue.** The eye reads depth from three
cues: (1) a value step between adjacent surfaces, (2) a consistent light direction, and (3) an edge where
two surfaces meet. A single flat fill has none of the three, so it reads as a *hole* or a *missing render*,
no matter which colour it is. The fix is a small, disciplined depth system — not a prettier hex code.

So: one template, four surface levels, one warm light source, one accent. Written down so it can be applied
mechanically.

---

## 1. The template I'd use: **Nocturne**

A dim cinema, not a black hole.

- **Stage**: a cool, desaturated blue-black (never `#000`). Cool because posters are usually warm; a neutral
  cool field makes them read as objects on a shelf rather than stains on paper.
- **Light**: one warm amber accent, the same family as the reader's paper, so the app still feels like one
  product while the video screen stops being a reading page. It is used at ~5% opacity for the ambient sheen
  and at full strength only for the accent itself (progress, play, focus).
- **Depth**: four surfaces separated by ~4–7% luminance each, plus 1 px hairlines at +14%. Enough to read as
  layers on an OLED phone; not so much that it looks like grey boxes.
- **Texture**: an optional 2% grain over the background, and a vertical sheen from the top. Together these
  kill the "flat fill" look more than any colour change would.

Light twin **Matinee** for anyone who cannot use a dark screen: cool off-white (not beige), white cards,
darker amber for contrast. Same structure, so components are theme-agnostic.

---

## 2. Where it applies

**The Videos area only** — the home deck, search, episode lists, player, saved videos, downloads. The reader
keeps `paper` / `Beige` / `Dark` untouched, because those are chosen for reading comfort.

One setting decides the edge: **Settings → Videos appearance**: `Match reading theme` (default off) ·
`Nocturne` · `Matinee`. Off by default because a beige video screen is the thing being fixed.

---

## 3. Tokens (exact)

### Nocturne — dark, the primary

| Token | Hex | Role | Contrast (computed) |
| --- | --- | --- | --- |
| `bg` | `#0C0E13` | the stage | — |
| `bgTop` | `#101319` | top of the sheen gradient | — |
| `surface` | `#14171E` | cards, search field, list rows | — |
| `surfaceAlt` | `#1B1F27` | pressed, track background, chips | — |
| `elevated` | `#222733` | sheets, menus, floating controls | — |
| `hairline` | `#2A3040` | 1 px borders (60–80% opacity in use) | — |
| `text` | `#F2F4F8` | titles, numbers | **17.5:1** on `bg`, 16.3 on `surface` |
| `dim` | `#B4BAC6` | secondary lines, overviews | **9.9:1** / 9.2 |
| `muted` | `#8A90A0` | meta, timestamps, hints | **6.1:1** / 5.6 |
| `accent` | `#E8A33D` | progress, play, active tab, "LIVE off" | **8.9:1** / 8.3 |
| `accentInk` | `#1A1206` | text/icon **on** accent | **8.6:1** |
| `accentSoft` | `#F0C071` | accent hover/secondary emphasis | — |
| `success` | `#4CC38A` | watched, playable, downloaded | 8.7 |
| `danger` | `#F0616D` | failed, refused stream | 6.1 |
| `live` | `#FF4D4F` | LIVE pill, live badge | 5.9 |
| `scrim` | `rgba(8,9,12,0.72)` | behind text over video/posters | — |
| `glass` | `rgba(20,23,30,0.55)` | iOS 26 bar/sheet tint | — |

### Matinee — light

| Token | Hex | Role | Contrast |
| --- | --- | --- | --- |
| `bg` | `#F7F8FA` | cool off-white, **not beige** | — |
| `surface` | `#FFFFFF` | cards | — |
| `surfaceAlt` | `#EFF1F5` | tracks, chips | — |
| `elevated` | `#E7EAF0` | sheets | — |
| `hairline` | `#D8DDE6` | borders | — |
| `text` | `#12151B` | | **17.2:1** on `bg` |
| `dim` | `#4A5160` | | 7.5 / 8.0 |
| `muted` | `#5F6776` | | **5.4 / 5.7** |
| `accent` | `#98590F` | darker amber so it passes on white | **5.2 / 5.6** |
| `accentInk` | `#FFFFFF` | | **5.6:1** on accent |
| `live` | `#D22B3F` · `success` `#1E7F53` · `danger` `#B8232F` | | 4.75 / 4.7 / 5.95 |

Everything above is ≥4.5:1 except decorative uses (`accentSoft` on light, 3.56:1 — large text / icons only).
That matters: `muted` in the current `night` theme is `#6B7280`, which is only ~4.0:1 on `#16181D` — the
timestamps on the episode rows are already marginal today.

---

## 4. The depth system (this is the "not flat" part)

```
elevated   #222733   ▔▔▔▔  sheets, menus, floating controls        lum 0.0203
surfaceAlt #1B1F27   ▔▔▔▔  pressed states, tracks                  lum 0.0136
surface    #14171E   ▔▔▔▔  cards, search field, rows               lum 0.0086
bg         #0C0E13   ▔▔▔▔  the stage                               lum 0.0044
```

Rules, applied everywhere:

1. **Never put a card directly on `bg` without a hairline.** `borderWidth: 1`, `borderColor: hairline` at
   70% — that edge is cue 3, and it is what makes the card look like an object.
2. **One light direction: from above.** The screen sheen (§5) sits at the top; shadows fall down.
3. **Shadows are downward and soft** (dark UI needs less shadow than light UI, and more separation):
   card `0 8 24 rgba(0,0,0,0.45)`, sheet `0 -12 40 rgba(0,0,0,0.55)`, floating button
   `0 4 12 rgba(0,0,0,0.35)`. Android: `elevation` 4 / 12 / 8, always with the hairline too.
4. **Max two levels of nesting.** A card inside a card inside a sheet is three greys the user cannot name;
   flatten instead.
5. **Borders over shadows on Android** — elevation shadows are weak and inconsistent; the hairline carries
   the depth there.

---

## 5. Gradients, sheen and texture

Three gradients and, optionally, grain. Stops are literal:

| Name | Where | Stops |
| --- | --- | --- |
| `sheen` | full screen, behind everything | `#101319` 0% → `transparent` 38% |
| `posterFade` | bottom of every poster/episode still | `transparent` 52% → `rgba(8,9,12,0.92)` 100% |
| `playerScrim` | top and bottom of the video | top: `rgba(8,9,12,0.7)` → `transparent` (96 pt); bottom mirrored |
| `sheetLift` | sheets/menus | `rgba(34,39,51,0.92)` → `rgba(12,14,19,1)` |
| `grain` (optional) | over `bg` only, 2–3% opacity | a 128×128 tiled PNG in `assets/` |

**Implementation, given what is installed** (`expo-image`, `expo-glass-effect`, `reanimated`,
`expo-symbols`; **no `expo-linear-gradient`**):

- **Now, without a rebuild**: draw gradients as 10–14 absolutely-positioned `View`s stepping opacity
  (for `sheen`, 6 bands is enough because the step is 6%). It is genuinely indistinguishable at these
  opacities and costs nothing.
- **At the next native rebuild**: `npx expo install expo-linear-gradient` and replace the bands with one
  component. Same props, so the call sites do not change.
- **Glass**: `expo-glass-effect` on iOS 26 for the player bars and the dropdown sheet; fallback (Android,
  older iOS) is `glass` colour + `hairline` + `sheetLift`. Never blur on Android "to match" — it looks like
  a smudge and costs frames.
- **Never** a gradient on text, and never a saturated gradient as a background. The only colour on the stage
  is the accent and the artwork.

---

## 6. Ambient colour from the artwork (the trick that makes it feel designed)

The deck can borrow a little colour from the poster — **at 6–10% opacity, never more**:

- **MovieBox items** already carry it: `cover.avgHueLight`, `cover.avgHueDark`, `cover.blurHash`. Use
  `blurHash` as the image placeholder (that is what it is for) and `avgHueDark` at 8% as a radial wash
  behind the item's detail header.
- **TMDB items** have no colour metadata. Do **not** sample the image at runtime (costly, and it makes the
  UI jump between renders). Use a **fixed genre → accent map** instead, so the wash is stable:

| genre | wash (8% over `bg`) |
| --- | --- |
| Drama | `#3A2C4A` |
| Comedy | `#3E3320` |
| Sci-Fi / Fantasy | `#1F3346` |
| Thriller / Crime | `#2A2438` |
| Animation / Family | `#24402F` |
| Documentary | `#2B3238` |
| default | none |

The rule: **the wash is a property of the title, not of the render.** Same title, same wash, every time.

---

## 7. Applying it, component by component

| Surface | Nocturne |
| --- | --- |
| Screen | `bg` + `sheen` behind; content padded 18 pt |
| Header | title `text` 18/700, back chevron `dim`; optional `glass` bar on iOS 26 |
| Search field | `surface` + `hairline`, radius 14, height 46; placeholder `muted`; the `[TMDB ▾]` segment separated by a 1 px `hairline` and using `accent` text |
| Dropdown sheet | `elevated` + `sheetLift`, radius 28 top corners, grabber `hairline`; selected row `surfaceAlt` + `accent` check |
| Deck card (poster) | image radius 16; `posterFade` over the bottom 45%; title `text` 14/600 two lines; meta `muted` 12; kind badge = pill `surfaceAlt` + `dim` 10/700 uppercase |
| Episode card | `surface` + `hairline`, radius 16; still 96×54 radius 10; `S1 E6` in `accent` 11/800; name `text` 15/600; date · runtime · ★ in `muted` 12; overview `dim` 13 two lines; progress track `surfaceAlt`, fill `accent` |
| Player card | radius 20, black fill behind `contain` video, `playerScrim` top/bottom, controls on `scrim`; play button 64 pt `accent` circle with `accentInk` glyph |
| LIVE pill | `live` background, white 10/800, radius 4, 3% pulse |
| Sports card | `surface`, two 28 pt team avatars + score in `text` 18/700, league `muted`; live → score in `live`, finished → `dim` |
| Skeletons | `surfaceAlt` blocks, shimmer = translateX of a 20%-white band (reanimated), 1.2 s loop |
| Empty state | icon `muted`, headline `text` 16/600, one line `muted`, primary button `accent` |
| Errors | `danger` for the dot/icon only; the sentence stays `text`/`dim` — never a red paragraph |

Type: system font (SF Pro / Roboto). Weights 400/500/600/700/800 only. Tracking: −0.2 on titles ≥20 pt,
+0.6 uppercase on 11 pt labels. **No new font files** — the app already ships `expo-font` for the reader and
a second family would be a third visual language.

Spacing: 4 · 8 · 12 · 16 · 20 · 24 · 32 · 40. Radii: 8 (badges) · 12 (inputs) · 16 (rows/cards) ·
20 (player) · 28 (sheets) · 999 (pills).

Motion: `120 ms` micro (press), `160 ms` fade, `220 ms` slide, `320 ms` sheet; standard easing
`cubic-bezier(0.2, 0, 0, 1)`, emphasized `cubic-bezier(0.05, 0.7, 0.1, 1)`. Reduce Motion → fades only.

---

## 8. Migration map (mechanical)

| Today (`readerThemes.ts`) | Videos uses |
| --- | --- |
| `theme.bg` | `bg` (+ `sheen`) |
| `theme.text` | `text` |
| `theme.muted` | `muted` for meta, `dim` for body text |
| `theme.bar` | `surface` |
| `theme.muted + '55'` used as a border | `hairline` (a real token, not an alpha of grey) |
| `theme.text` used as a chip's active background (light text on dark, inverted) | `surfaceAlt` for the chip, `accent` for the active dot/label — **inverting is what makes it look like a form, not an app** |

The videos screen reads `theme.*` in ~40 places. The swap is: add `src/constants/videoTheme.ts` exporting
`NOCTURNE` / `MATINEE` with the same four key names **plus** the new ones, then the existing call sites keep
working while the new components use the richer tokens.

---

## 9. Do not

- Pure `#000000` (OLED banding, and it reads as "off").
- More than one accent hue. The wash (§6) is not an accent.
- Saturated poster colour as a background — 8% maximum, or the UI becomes camouflage.
- Blur on Android, or blur behind text without a `scrim`.
- A gradient on text, a drop shadow on text, or an outline on text (use `scrim`).
- Three fonts, or a custom font for the video UI.
- Chips that invert the whole theme to indicate selection.

---

## 10. Phases

| Phase | Scope | Needs a rebuild? |
| --- | --- | --- |
| **P0** | `videoTheme.ts` with the tokens; swap the ~40 `theme.*` uses; hairline borders on cards; accent progress | no |
| **P1** | Banded gradients (sheen, posterFade, playerScrim, sheetLift); skeletons with shimmer | no |
| **P2** | `expo-linear-gradient` replacing the bands; `expo-glass-effect` bars on iOS 26 | **yes** |
| **P3** | Poster/`avgHue` wash and the genre map; grain tile | no |

Acceptance for P0 alone: the same screen, same layout, and it stops looking like a reading page — cards
have edges, the stage is cool, the accent is the only warmth.
