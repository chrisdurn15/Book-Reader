// Where a party link lands.
//
// The link carries everything: the room code (there only to be shown), which item, which episode, and how far in
// the sender was. This route's whole job is to read that and hand it to the videos screen, which already owns the
// item path and the player. Nothing is fetched here and no room is joined — that is P0 in WATCH-PARTY-INVITES.md:
// a link that puts two people at the same moment, with no broker and no account.
//
// The guest never searches, and is never told what is playing: the item id in the link is the answer.

import { router, useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { videoTheme } from '../../constants/videoTheme';
import { parseInvite } from '../../services/party/sync';

export default function PartyLandingScreen() {
  const params = useLocalSearchParams<{ code?: string; i?: string; s?: string; e?: string; t?: string; at?: string }>();
  const vt = videoTheme();

  useEffect(() => {
    const invite = parseInvite(params as Record<string, unknown>);
    if (!invite) return;
    // replace, not push: a landing page that stays in the history means Back returns to a screen that
    // immediately redirects again.
    router.replace({
      pathname: '/videos',
      params: {
        open: invite.itemId,
        ...(invite.season != null ? { s: String(invite.season) } : {}),
        ...(invite.episode != null ? { e: String(invite.episode) } : {}),
        t: String(Math.round(invite.positionSec)),
        play: '1',
      },
    });
  }, [params]);

  const valid = !!parseInvite(params as Record<string, unknown>);

  return (
    <View style={[styles.center, { backgroundColor: vt.bg }]}>
      {valid ? (
        <>
          <ActivityIndicator color={vt.muted} />
          <Text style={{ color: vt.muted, marginTop: 12 }}>Getting it ready…</Text>
        </>
      ) : (
        <>
          <Text style={{ color: vt.text, fontSize: 17, fontWeight: '700', textAlign: 'center' }}>
            That link is not a watch party
          </Text>
          <Text style={{ color: vt.muted, marginTop: 8, textAlign: 'center' }}>
            Ask for the invitation again, or start one yourself from the Movies &amp; TV player.
          </Text>
          <Text
            onPress={() => router.replace('/')}
            style={{ color: vt.accent, marginTop: 20, fontWeight: '700' }}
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
