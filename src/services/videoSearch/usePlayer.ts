// The player hook, native side.
//
// One name for "give me a player", resolved per platform by Metro: this file on a phone, `usePlayer.web.ts` in a
// browser. The web one exists because `expo-video`'s web implementation cannot decode HLS — see `webPlayer.ts`.
// On a phone there is nothing to add, so this is a straight re-export and the app's call sites are unchanged.

export { useVideoPlayer as usePlayer } from 'expo-video';
