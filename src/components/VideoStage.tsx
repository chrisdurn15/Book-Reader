// The video surface, native side.
//
// One component for "draw the player", resolved per platform by Metro: this file on a phone, `VideoStage.web.tsx` in
// a browser. It is a component rather than a prop because the two platforms do not agree on what the surface is — a
// native view with the system's own controls, versus an `<video>` element that `hls.js` has to be attached to.

import { VideoView, type VideoPlayer } from 'expo-video';

type Props = {
  player: VideoPlayer;
  style?: object;
  /** Background playback and picture in picture, from the Playback settings sheet. */
  pip?: boolean;
};

export function VideoStage({ player, style, pip }: Props) {
  return (
    <VideoView
      player={player}
      style={style}
      fullscreenOptions={{ enable: true }}
      contentFit="contain"
      // Always true, so the control exists; `startsPictureInPictureAutomatically` decides whether it happens without
      // being asked. Both only mean anything in a build carrying the native flags — the expo-video plugin in app.json.
      allowsPictureInPicture
      startsPictureInPictureAutomatically={pip}
    />
  );
}
