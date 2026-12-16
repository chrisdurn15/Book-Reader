// The party QR code, web side.
//
// Why it exists: the Windows machine is showing the room on a monitor, and the person who needs the invitation is
// holding the phone. Typing a twelve-character code across from a screen is the worst part of that hand-off, so the
// code is drawn as a QR of `bookreader://party/<code>` — the shortest invitation, which the app's landing route already
// understands as "join this room, it will tell you what to play".
//
// Three notes:
//
//   - **`qrcode` is imported only from this file**, and Metro resolves `.web.tsx` only for the browser, so a phone build
//     carries no QR encoder at all.
//   - **SVG, not canvas.** `QRCode.toString(..., { type: 'svg' })` is pure JavaScript with no canvas, which is what makes
//     it usable here.
//   - **`Buffer` has to be shimmed.** The encoder's core allocates byte arrays with `Buffer`, which a browser bundle does
//     not have; without the two lines below the sheet throws `Buffer is not defined` the moment a QR is drawn. The
//     polyfill is imported by this file only, so it never reaches a native build either.
//   - **A custom scheme has a caveat.** A phone with the app installed will offer to open `bookreader://` when the
//     camera reads it; one without the app gets nothing, because a custom scheme has no web fallback (§3b.1). That is
//     why the code itself is printed beside the image.

import { Buffer } from 'buffer';
import QRCode from 'qrcode';
import { createElement, useEffect, useState } from 'react';

import { videoTheme } from '../constants/videoTheme';
import { partyCodeLink } from '../services/party/sync';

const scope = globalThis as { Buffer?: unknown };
if (!scope.Buffer) scope.Buffer = Buffer;

type Props = { code: string };

/** Big enough to scan from a monitor at arm's length, small enough not to swamp the sheet. */
const SIZE = 196;

export function PartyQR({ code }: Props) {
  const vt = videoTheme();
  const [src, setSrc] = useState('');

  useEffect(() => {
    if (!code) return;
    let alive = true;
    const link = partyCodeLink(code);
    QRCode.toString(link, { type: 'svg', margin: 1, width: SIZE, errorCorrectionLevel: 'M' })
      .then((svg) => {
        // Written from a promise callback, never during render: the sheet is already open and its code is already
        // readable, so a delay here costs nothing.
        if (alive) setSrc('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg));
      })
      .catch((e) => {
        // A QR that fails to draw leaves the code beside it, which is the fallback the share message already relies on.
        console.log('[party] could not draw the QR: ' + (e instanceof Error ? e.message : String(e)));
      });
    return () => {
      alive = false;
    };
  }, [code]);

  return createElement(
    'div',
    { style: { display: 'flex', alignItems: 'center', gap: 14, padding: '10px 18px 4px' } },
    // A white plate behind the modules: a QR read from a dark screen is unreliable, and every scanner expects quiet
    // zones the same colour as the plate.
    createElement(
      'div',
      {
        style: {
          width: SIZE,
          height: SIZE,
          borderRadius: 10,
          background: '#fff',
          padding: 6,
          boxSizing: 'border-box',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        },
      },
      src
        ? createElement('img', {
            src,
            width: SIZE - 12,
            height: SIZE - 12,
            alt: 'QR code for joining this watch party',
            style: { display: 'block' },
          })
        : null,
    ),
    createElement(
      'div',
      { style: { flex: 1, color: vt.muted, font: '400 12px system-ui, -apple-system, sans-serif', lineHeight: '17px' } },
      'Scan with the phone camera to join. It opens the app if it is installed — otherwise type the code above.',
    ),
  );
}
