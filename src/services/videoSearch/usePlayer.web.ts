// The player hook, web side.
//
// A `WebPlayer` instead of `expo-video`'s, because the latter cannot decode HLS and the catalogue answers with HLS —
// for episodes as well as films. Kept to the same shape so `videos.tsx` does not branch on platform anywhere.
//
// `hls.js` is imported (transitively) from here and nowhere else, and Metro resolves this file only for web, so a
// phone bundle never carries it.

import { useEffect, useMemo } from 'react';

import { WebPlayer } from './webPlayer';

export function usePlayer(_source?: unknown): WebPlayer {
  const player = useMemo(() => new WebPlayer(), []);
  useEffect(() => () => player.destroy(), [player]);
  return player;
}
