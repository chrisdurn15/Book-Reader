// Reading themes shared by the reader and the Movies & TV screen.
export const THEMES = {
  paper: { name: 'Light', bg: '#FAF7F0', text: '#2B2B2B', muted: '#8A857A', bar: '#EFEADD' },
  sepia: { name: 'Beige', bg: '#F1E4C8', text: '#4A3B25', muted: '#8F7B5A', bar: '#E6D5B0' },
  night: { name: 'Dark', bg: '#16181D', text: '#C9CED6', muted: '#6B7280', bar: '#20232A' },
} as const;
export type ThemeKey = keyof typeof THEMES;
