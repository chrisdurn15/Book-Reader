// Where a party link lands.
//
// The link carries the room code, and *may* also carry which item, which episode, and how far in the sender was.
// This route's whole job is to read that and hand it to the videos screen, which already owns the item path, the
// player, and now the room.
//
// Two shapes arrive here, and both are complete invitations:
//
//   1. **A link with an item** — `bookreader://party/CODE?i=<item>&s=&e=&t=&at=&p=`. The guest opens that item at
//      that moment immediately, without waiting for a broker, and joins the room so the drift loop can take over.
//   2. **A bare code** — `bookreader://party/CODE`, which is what somebody types after hearing the code read out
//      (§3c). There is nothing to open until the room's first state message says what is playing, so this route
//      forwards the code and lets the videos screen wait.
//
// Nothing is fetched here and no room is joined here: the videos screen does both, because it is the screen that
// owns the player.

import { router, useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { videoTheme } from '../../constants/videoTheme';
import { parseInvite } from '../../services/party/sync';

export default function PartyLandingScreen() {
  const params = useLocalSearchParams<{
    code?: string;
    i?: string;
    s?: string;
    e?: string;
    t?: string;
    at?: string;
    p?: string;
  }>();
  const vt = videoTheme();
  const invite = parseInvite(params as Record<string, unknown>);

  useEffect(() => {
    if (!invite) return;
    const withItem = !!invite.itemId;
    // replace, not push: a landing page that stays in the history means Back returns to a screen that immediately
    // redirects again.
    router.replace({
      pathname: '/videos',
      params: {
        party: invite.code,
        ...(withItem ? { open: invite.itemId, play: '1' } : {}),
        ...(invite.season != null ? { s: String(invite.season) } : {}),
        ...(invite.episode != null ? { e: String(invite.episode) } : {}),
        ...(withItem ? { t: String(Math.round(invite.positionSec)) } : {}),
        // `at` rides along even for a bare code: it is what tells the guest how stale the invitation is, and with
        // an item it is the difference between landing beside the host and landing minutes behind (§3b.1).
        at: String(invite.sentAt),
        ...(invite.playing ? { p: '1' } : {}),
      },
    });
    // `invite` is derived from params; the effect must run when the params change, not on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);

  return (
    <View style={[styles.center, { backgroundColor: vt.bg }]}>
      {invite ? (
        <>
          <ActivityIndicator color={vt.muted} />
          <Text style={{ color: vt.muted, marginTop: 12 }}>Joining the party…</Text>
        </>
      ) : (
        <>
          <Text style={{ color: vt.text, fontSize: 17, fontWeight: '700', textAlign: 'center' }}>
            That link is not a watch party
          </Text>
          <Text style={{ color: vt.muted, marginTop: 8, textAlign: 'center' }}>
            A party link looks like <Text style={{ color: vt.dim }}>bookreader://party/ABC-DEFG-HJKM</Text>. Ask for
            it again, or open Movies &amp; TV and type the code under Watch together.
          </Text>
          <Text
            onPress={() => router.replace('/videos')}
            style={{ color: vt.accent, marginTop: 20, fontWeight: '700' }}
            accessibilityRole="button"
          >
            Open Movies &amp; TV
          </Text>
          <Text
            onPress={() => router.replace('/')}
            style={{ color: vt.muted, marginTop: 12, fontWeight: '600' }}
            accessibilityRole="button"
          >
            Go home
          </Text>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
});
