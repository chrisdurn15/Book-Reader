// The video surface and its controls, web side.
//
// Two requirements forced a custom control bar here, and neither exists in the browser's own:
//
//   - **skip ±10 s beside play**, and
//   - **a timestamp above the cursor while hovering the timeline.**
//
// Chrome's control bar lives in closed shadow DOM: it cannot be extended, styled or listened to. So the element runs
// with `controls` off and this file draws the bar — play/pause, −10, +10, a timeline that previews the time under the
// pointer, elapsed/total, mute, fullscreen. That is the same set a normal player offers, which is what it replaces.
//
// Everything is real DOM rather than React Native views: the timeline needs `getBoundingClientRect` and raw mouse
// positions to place the preview and to seek accurately, and this file only ever runs in a browser.
//
// Two details carried over deliberately:
//
//   - **The sizing.** `width: 100%` with a 16:9 box is about 790 px tall on a desktop window, and a control bar at the
//     element's bottom edge then sits below the fold — the picture plays and appears to have no timeline at all.
//     `maxHeight` in viewport units keeps it on screen; `object-fit: contain` letterboxes rather than distorts.
//   - **The party.** It needs nothing from this file. A seek made here is picked up by the drift loop as a local action
//     and published as a shared seek, exactly as the platform's own controls were.

/* eslint-disable react-hooks/refs, react-hooks/immutability --
   This file is a DOM adapter, not a state-driven component. The refs are genuine host nodes (`<video>`, the timeline,
   the fullscreen frame) and `player` is a class instance whose setters *are* its API, so the compiler's "ref read
   during render" and "hook argument mutated" rules are syntactically right and semantically wrong here. Everything
   that touches either runs in an event handler, an effect, or a ref callback. */

import { createElement, useCallback, useEffect, useRef, useState } from 'react';

import { videoTheme } from '../constants/videoTheme';
import type { WebPlayer } from '../services/videoSearch/webPlayer';

type Props = {
  player: WebPlayer;
  /** A React Native style from the screen. Only the width survives the trip into CSS. */
  style?: { width?: unknown; aspectRatio?: unknown };
  // Accepted for a shared signature with the native stage; a browser tab has its own picture-in-picture control.
  pip?: boolean;
};

/** Seconds the skip buttons move. */
const SKIP_SEC = 10;

function clock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0
    ? h + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0')
    : m + ':' + String(s).padStart(2, '0');
}

const MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace';
const UI = 'system-ui, -apple-system, sans-serif';

export function VideoStage({ player, style }: Props) {
  const vt = videoTheme();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);

  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  /** Where the pointer is over the timeline, in pixels and in seconds. Null when it is elsewhere. */
  const [hover, setHover] = useState<{ x: number; seconds: number } | null>(null);

  // The element and the player that owns it, in one ref callback: `attach` both binds and unbinds.
  const bindVideo = useCallback(
    (element: HTMLVideoElement | null) => {
      videoRef.current = element;
      player.attach(element);
    },
    [player],
  );

  // The bar's state. `timeupdate` fires about four times a second and stops while paused, so a light poll keeps the
  // playhead and the button glyphs honest in both directions — including a seek made from anywhere else (the party,
  // a keyboard shortcut, the element itself).
  useEffect(() => {
    const tick = () => {
      const element = videoRef.current;
      if (!element) return;
      setPosition((was) => (Math.abs(was - (element.currentTime || 0)) < 0.05 ? was : element.currentTime || 0));
      setDuration((was) => {
        const next = Number.isFinite(element.duration) ? element.duration : 0;
        return Math.abs(was - next) < 0.05 ? was : next;
      });
      setPlaying((was) => {
        const next = !element.paused && !element.ended;
        return was === next ? was : next;
      });
      setMuted((was) => (was === element.muted ? was : element.muted));
    };
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, []);

  const seekTo = (seconds: number) => {
    const limit = duration > 0 ? duration : Number.POSITIVE_INFINITY;
    const target = Math.max(0, Math.min(limit, seconds));
    // Through the player, so a seek asked for before the media can take it is queued rather than lost.
    player.currentTime = target;
    setPosition(target);
  };

  const seekBy = (delta: number) => seekTo((videoRef.current?.currentTime ?? 0) + delta);

  const togglePlay = () => {
    const element = videoRef.current;
    if (!element) return;
    if (element.paused || element.ended) player.play();
    else player.pause();
  };

  const toggleMute = () => {
    const element = videoRef.current;
    if (!element) return;
    element.muted = !element.muted;
    setMuted(element.muted);
  };

  const toggleFullscreen = () => {
    const frame = frameRef.current;
    const doc = (globalThis as { document?: Document }).document;
    try {
      if (doc?.fullscreenElement) void doc.exitFullscreen?.();
      else void frame?.requestFullscreen?.();
    } catch {
      // A browser that refuses fullscreen is still a working player.
    }
  };

  /** Pointer position → seconds, clamped to the media. Shared by the hover preview and click-to-seek. */
  const timeAt = (clientX: number): { x: number; seconds: number } | null => {
    const track = trackRef.current;
    if (!track || duration <= 0) return null;
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) return null;
    const x = Math.max(0, Math.min(rect.width, clientX - rect.left));
    return { x, seconds: (x / rect.width) * duration };
  };

  const progress = duration > 0 ? Math.min(100, (position / duration) * 100) : 0;

  const control = (label: string, onPress: () => void, title: string, primary = false) =>
    createElement(
      'button',
      {
        type: 'button',
        onClick: onPress,
        title,
        'aria-label': title,
        style: {
          background: primary ? vt.accent : 'transparent',
          color: primary ? vt.accentInk : vt.text,
          border: '1px solid ' + (primary ? vt.accent : vt.hairline),
          borderRadius: 8,
          padding: '5px 10px',
          font: '700 12px ' + UI,
          lineHeight: '18px',
          minWidth: 38,
          cursor: 'pointer',
        },
      },
      label,
    );

  const timeline = createElement(
    'div',
    {
      ref: trackRef,
      onMouseMove: (event: MouseEvent) => {
        const at = timeAt(event.clientX);
        if (at) setHover(at);
      },
      onMouseLeave: () => setHover(null),
      onClick: (event: MouseEvent) => {
        const at = timeAt(event.clientX);
        if (at) seekTo(at.seconds);
      },
      style: {
        position: 'relative',
        flex: 1,
        height: 22,
        display: 'flex',
        alignItems: 'center',
        cursor: 'pointer',
        margin: '0 6px',
        // The preview is drawn above the bar, so nothing may clip this box.
        overflow: 'visible',
      },
    },
    createElement('div', {
      style: {
        position: 'absolute',
        left: 0,
        right: 0,
        height: 4,
        borderRadius: 2,
        background: vt.hairline,
        pointerEvents: 'none',
      },
    }),
    createElement('div', {
      style: {
        position: 'absolute',
        left: 0,
        width: progress + '%',
        height: 4,
        borderRadius: 2,
        background: vt.accent,
        pointerEvents: 'none',
      },
    }),
    // The playhead, carrying its own time.
    //
    // A marker on the timeline that reads the position it is standing on, so the bar answers "where am I and what time
    // is that" in one glance instead of making the eye travel to the clock at the far right. It updates with the same
    // quarter-second poll as the rest of the bar, which is what makes it live rather than a caption.
    //
    // Only while the pointer is over the timeline: at rest the bar is a progress line and nothing else, which is what a
    // player should look like when nobody is touching it. Both bubbles are up together then, so the playhead's sits a
    // notch higher and they stack instead of colliding.
    hover && duration > 0
      ? createElement(
          'div',
          {
            style: {
              position: 'absolute',
              left: progress + '%',
              bottom: 36,
              transform: 'translateX(-50%)',
              background: vt.accent,
              color: vt.accentInk,
              borderRadius: 6,
              padding: '2px 6px',
              font: '700 11px ' + MONO,
              whiteSpace: 'nowrap',
              pointerEvents: 'none',
              // Under the cursor's bubble: the one being pointed at is the one to read first.
              zIndex: 1,
            },
          },
          clock(position),
        )
      : null,
    hover && duration > 0
      ? createElement('div', {
          style: {
            position: 'absolute',
            left: progress + '%',
            top: '50%',
            transform: 'translate(-50%, -50%)',
            width: 12,
            height: 12,
            // `50%`, not a half-width in pixels: a CSS border is added *outside* `width`, so the old 10px box with a 2px
            // ring was really 14px across and a 5px radius rounded its corners without ever making a circle.
            // A percentage radius is resolved against the border box, so this stays round whatever the border does.
            borderRadius: '50%',
            boxSizing: 'border-box',
            background: vt.accent,
            border: '2px solid ' + vt.surface,
            pointerEvents: 'none',
            zIndex: 1,
          },
        })
      : null,
    hover
      ? createElement(
          'div',
          {
            style: {
              position: 'absolute',
              left: hover.x + 'px',
              bottom: 18,
              transform: 'translateX(-50%)',
              background: 'rgba(0,0,0,0.86)',
              color: vt.text,
              border: '1px solid ' + vt.hairline,
              borderRadius: 6,
              padding: '2px 6px',
              font: '600 11px ' + MONO,
              whiteSpace: 'nowrap',
              pointerEvents: 'none',
              zIndex: 2,
            },
          },
          clock(hover.seconds),
        )
      : null,
  );

  const bar = createElement(
    'div',
    {
      style: {
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        padding: '7px 12px',
        background: vt.surface,
        borderTop: '1px solid ' + vt.hairline,
        overflow: 'visible',
      },
    },
    control(playing ? '❙❙' : '▶', togglePlay, playing ? 'Pause' : 'Play', true),
    control('−10', () => seekBy(-SKIP_SEC), 'Back 10 seconds'),
    control('+10', () => seekBy(SKIP_SEC), 'Forward 10 seconds'),
    timeline,
    createElement(
      'span',
      {
        style: {
          color: vt.muted,
          font: '600 12px ' + MONO,
          minWidth: 96,
          textAlign: 'right',
        },
      },
      clock(position) + ' / ' + clock(duration),
    ),
    control(muted ? '🔇' : '🔊', toggleMute, muted ? 'Unmute' : 'Mute'),
    control('⛶', toggleFullscreen, 'Fullscreen'),
  );

  return createElement(
    'div',
    { ref: frameRef, style: { width: '100%', background: '#000', position: 'relative' } },
    createElement('video', {
      ref: bindVideo,
      // No `controls`: the bar below *is* the control surface, and Chrome's own timeline cannot carry a hover preview.
      controls: false,
      playsInline: true,
      preload: 'metadata',
      onClick: togglePlay,
      style: {
        width: typeof style?.width === 'string' ? style.width : '100%',
        aspectRatio: '16 / 9',
        maxHeight: '62vh',
        display: 'block',
        backgroundColor: '#000',
        objectFit: 'contain',
        cursor: 'pointer',
      },
    }),
    bar,
  );
}
