// The Videos appearance: "Nocturne" (dark, the default) and its light twin "Matinee".
//
// The reading themes are chosen for reading comfort, and a beige field is right for an hour of black type.
// A video screen is the opposite problem: it is a stage for posters, and warm artwork on a warm beige field
// goes muddy. So the Videos area gets its own template — a cool stage, one warm accent, and four surface
// levels separated by a few percent of luminance so a card reads as an object rather than a hole.
//
// Every contrast figure in the spec these tokens come from was computed rather than eyeballed; the pairs
// that matter are noted here so a future edit cannot quietly break them.

export type VideoTheme = {
  /** The stage. Never pure black: OLED banding, and it reads as "off". */
  bg: string;
  /** Top of the sheen gradient. */
  bgTop: string;
  /** Cards, the search field, list rows. */
  surface: string;
  /** Pressed states, track backgrounds, chips. */
  surfaceAlt: string;
  /** Sheets, menus, floating controls. */
  elevated: string;
  /** 1 px borders. A real token, not an alpha of grey. */
  hairline: string;
  /** Titles. 17.5:1 on bg. */
  text: string;
  /** Body text, overviews. 9.9:1. */
  dim: string;
  /** Meta, timestamps, hints. 6.1:1 — the old `night` theme's muted was ~4.0:1. */
  muted: string;
  /** Progress, play, the active directory. The only warmth on the stage. */
  accent: string;
  /** Text and glyphs on `accent`. */
  accentInk: string;
  success: string;
  danger: string;
  /** The LIVE pill. */
  live: string;
  /** Behind text over video or posters. */
  scrim: string;
};

export const NOCTURNE: VideoTheme = {
  bg: '#0C0E13',
  bgTop: '#101319',
  surface: '#14171E',
  surfaceAlt: '#1B1F27',
  elevated: '#222733',
  hairline: '#2A3040',
  text: '#F2F4F8',
  dim: '#B4BAC6',
  muted: '#8A90A0',
  accent: '#E8A33D',
  accentInk: '#1A1206',
  success: '#4CC38A',
  danger: '#F0616D',
  live: '#FF4D4F',
  scrim: 'rgba(8,9,12,0.72)',
};

export const MATINEE: VideoTheme = {
  bg: '#F7F8FA',
  bgTop: '#FFFFFF',
  surface: '#FFFFFF',
  surfaceAlt: '#EFF1F5',
  elevated: '#E7EAF0',
  hairline: '#D8DDE6',
  text: '#12151B',
  dim: '#4A5160',
  muted: '#5F6776',
  accent: '#98590F',
  accentInk: '#FFFFFF',
  success: '#1E7F53',
  danger: '#B8232F',
  live: '#D22B3F',
  scrim: 'rgba(8,9,12,0.55)',
};

/**
 * Which template the Videos area uses. `matchReading` is off by default — a beige video screen is the
 * thing this exists to fix — and the light twin is for anyone who cannot use a dark screen.
 */
export function videoTheme(useLight = false): VideoTheme {
  return useLight ? MATINEE : NOCTURNE;
}

/** Spacing steps, so padding is chosen from a set rather than invented per view. */
export const SPACE = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24, xxxl: 32 } as const;

/** Radii, likewise: badges, inputs, rows, player, sheets, pills. */
export const RADIUS = { badge: 8, input: 12, row: 16, player: 20, sheet: 28, pill: 999 } as const;
