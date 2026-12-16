// The party QR code, native side.
//
// A no-op on purpose. The code is drawn by `PartyQR.web.tsx` — scanning a QR from a phone to join a party the phone is
// already in answers nothing, and the person holding the phone has the share sheet instead. Keeping a native file means
// the party sheet stays one file for both platforms without a `Platform.OS` branch inside it.

type Props = { code: string };

export function PartyQR(_props: Props) {
  return null;
}
