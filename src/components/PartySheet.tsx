// The party sheet: the room's whole interface, in one place.
//
// WATCH-PARTY-INVITES.md §8 lists a `PartySheet.tsx` that owns "Start / Join, the code, the share button, the roster".
// That is this file. Two decisions it makes explicitly:
//
//   - **The code is shown, and can be typed.** §3a's message always contains a plain code, and until it was accepted
//     here the code was decoration — which left Windows and an iPhone with no meeting point at all, because iOS will
//     not open a `bookreader://` link from most apps.
//   - **The status line is computed, never claimed.** §4.2 is emphatic: "a party where the app admits it is 0.4 s
//     behind is trustworthy; one that silently drifts is not". So the text comes from `partyStatusLabel`, which reads
//     the same numbers the correction loop uses.

import { useState } from 'react';
import { Alert, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { videoTheme } from '../constants/videoTheme';
import { parseInvite } from '../services/party/sync';
import { partyStatusLabel, type PartyView } from '../services/party/useParty';
import { PartyQR } from './PartyQR';

type Props = {
  visible: boolean;
  onClose: () => void;
  party: PartyView;
  /** Something is playing, so a party can start from here. */
  canStart: boolean;
  onStart: () => void;
  onShare: () => void;
  /** Why the last start attempt failed. Shown here because a silent no-op is the one outcome worth ruling out. */
  startError?: string;
};

const STATUS_COLOUR = {
  live: 'success',
  connecting: 'accent',
  reconnecting: 'accent',
  down: 'danger',
  ended: 'muted',
  idle: 'muted',
} as const;

export function PartySheet({ visible, onClose, party, canStart, onStart, onShare, startError }: Props) {
  const vt = videoTheme();
  const [entry, setEntry] = useState('');
  const [error, setError] = useState('');

  const dotColour = vt[STATUS_COLOUR[party.status] ?? 'muted'];
  const statusText = partyStatusLabel(party.status, party.behind, party.playing);
  const watching = party.peers.length;

  /** Deleting is anyone's to do: no owner, so no permission to ask for. */
  function deleteParty() {
    const doIt = () => {
      party.close();
      onClose();
    };
    if (Platform.OS === 'web') {
      const ask = (globalThis as { confirm?: (m: string) => boolean }).confirm;
      if (ask?.('Delete this party for everyone who joined?')) doIt();
      return;
    }
    Alert.alert('Delete this party?', 'Everyone who joined will lose it.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: doIt },
    ]);
  }

  function join() {
    const text = entry.trim();
    if (!text) return;
    // Accepts a pasted link *or* a typed code: `parseInvite` returns a code-only invitation, and a link that carries an
    // item id is the same room with a head start.
    const invite = parseInvite(text);
    if (!invite) {
      setError('That is not a code or an invitation. It looks like ABC-DEFG-HJKM.');
      return;
    }
    if (!party.join(invite.code)) {
      setError('Could not use that code.');
      return;
    }
    setError('');
    setEntry('');
  }

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable style={[styles.sheet, { backgroundColor: vt.bg, borderColor: vt.hairline }]} onPress={() => {}}>
          <View style={styles.head}>
            <Text style={{ color: vt.text, fontSize: 18, fontWeight: '800' }}>Watch together</Text>
            <Pressable onPress={onClose} hitSlop={12} accessibilityLabel="Close">
              <Text style={{ color: vt.muted, fontSize: 16, fontWeight: '700' }}>{'\u2715'}</Text>
            </Pressable>
          </View>

          {party.notice ? (
            <Text style={{ color: vt.accent, fontSize: 13, paddingHorizontal: 18, paddingBottom: 8 }}>{party.notice}</Text>
          ) : null}

          {startError ? (
            <Text style={{ color: vt.danger, fontSize: 13, paddingHorizontal: 18, paddingBottom: 8 }}>{startError}</Text>
          ) : null}

          {party.active ? (
            <ScrollView>
              <View style={styles.codeBox}>
                <Text style={[styles.label, { color: vt.muted }]}>ROOM CODE</Text>
                <Text selectable style={{ color: vt.text, fontSize: 26, fontWeight: '800', letterSpacing: 2, marginTop: 4 }}>
                  {party.code}
                </Text>
                <Text style={{ color: vt.muted, fontSize: 12, marginTop: 6 }}>
                  Anyone with this code can join. Read it out, or send the link.
                </Text>
              </View>

              {/* Scannable on the web, a no-op on a phone: see `PartyQR.web.tsx`. */}
              <PartyQR code={party.code} />

              <View style={[styles.statusRow, { borderColor: vt.hairline }]}>
                <View style={[styles.dot, { backgroundColor: dotColour }]} />
                <Text style={{ color: vt.text, fontSize: 14, fontWeight: '600', flex: 1 }}>
                  {/* Never "Connected" before the relay has said so: the first moment of a room is "Starting…". */}
                  {statusText || 'Starting…'}
                </Text>
                <Text style={{ color: vt.muted, fontSize: 12 }}>
                  {watching} in the room
                  {party.relay ? ' · ' + party.relay : ''}
                </Text>
              </View>

              {watching < 2 ? (
                <Text style={{ color: vt.muted, fontSize: 13, paddingHorizontal: 18, paddingVertical: 10 }}>
                  Nobody else is here yet. Send the invitation and this room will pick them up when they arrive.
                </Text>
              ) : (
                <Text style={{ color: vt.muted, fontSize: 13, paddingHorizontal: 18, paddingVertical: 10 }}>
                  Play, pause and seek are shared: whoever does it last moves everyone. A seek under 0.3 s is left
                  alone, and a gap under 1.5 s is closed by a speed nudge rather than a jump.
                </Text>
              )}

              <View style={styles.actions}>
                <Pressable
                  onPress={onShare}
                  style={[styles.btn, { backgroundColor: vt.accent, borderColor: vt.accent }]}
                  accessibilityRole="button"
                >
                  <Text style={{ color: vt.accentInk, fontWeight: '800' }}>Share invitation</Text>
                </Pressable>
                {party.canExtend ? (
                  <Pressable
                    onPress={party.extend}
                    style={[styles.btn, { borderColor: vt.hairline, backgroundColor: vt.surface }]}
                    accessibilityRole="button"
                  >
                    <Text style={{ color: vt.text, fontWeight: '700' }}>Extend 2 h</Text>
                  </Pressable>
                ) : null}
                <Pressable
                  onPress={() => {
                    party.leave();
                    onClose();
                  }}
                  style={[styles.btn, { borderColor: vt.hairline, backgroundColor: vt.surface }]}
                  accessibilityRole="button"
                >
                  <Text style={{ color: vt.danger, fontWeight: '700' }}>Leave</Text>
                </Pressable>
                <Pressable
                  onPress={deleteParty}
                  style={[styles.btn, { borderColor: vt.hairline, backgroundColor: vt.surface }]}
                  accessibilityRole="button"
                >
                  <Text style={{ color: vt.danger, fontWeight: '700' }}>Delete party</Text>
                </Pressable>
              </View>
            </ScrollView>
          ) : (
            <ScrollView keyboardShouldPersistTaps="handled">
              <Text style={{ color: vt.muted, fontSize: 13, paddingHorizontal: 18, paddingBottom: 12, lineHeight: 19 }}>
                Start a room on what you are playing now, and send the code or the link. Whoever joins lands at the
                same moment and follows you from there — on a phone, on another network, or on this web build.
              </Text>

              <View style={styles.actions}>
                <Pressable
                  onPress={onStart}
                  disabled={!canStart}
                  style={[
                    styles.btn,
                    { backgroundColor: canStart ? vt.accent : vt.surface, borderColor: canStart ? vt.accent : vt.hairline },
                  ]}
                  accessibilityRole="button"
                >
                  <Text style={{ color: canStart ? vt.accentInk : vt.muted, fontWeight: '800' }}>
                    {canStart ? 'Start a party here' : 'Play something first'}
                  </Text>
                </Pressable>
              </View>

              {/* The one use of `label` that is not inside an already-padded container: every other instance sits in
                  `codeBox` or a row that pads by 18. Without this it started at the sheet's left border, against the
                  rounded corner, and read as clipped rather than as a heading. */}
              <Text style={[styles.label, { color: vt.muted, marginTop: 18, paddingHorizontal: 18 }]}>OR JOIN ONE</Text>
              <View style={styles.joinRow}>
                <TextInput
                  value={entry}
                  onChangeText={(t) => {
                    setEntry(t);
                    setError('');
                  }}
                  placeholder="ABC-DEFG-HJKM"
                  placeholderTextColor={vt.muted}
                  autoCapitalize="characters"
                  autoCorrect={false}
                  onSubmitEditing={join}
                  returnKeyType="go"
                  style={[styles.input, { color: vt.text, borderColor: vt.hairline, backgroundColor: vt.surface }]}
                />
                <Pressable
                  onPress={join}
                  style={[styles.joinBtn, { backgroundColor: vt.surfaceAlt, borderColor: vt.hairline }]}
                  accessibilityRole="button"
                >
                  <Text style={{ color: vt.text, fontWeight: '800' }}>Join</Text>
                </Pressable>
              </View>
              {error ? (
                <Text style={{ color: vt.danger, fontSize: 12, paddingHorizontal: 18, paddingTop: 6 }}>{error}</Text>
              ) : (
                <Text style={{ color: vt.muted, fontSize: 12, paddingHorizontal: 18, paddingTop: 6 }}>
                  Paste an invitation link too — that skips straight to the right episode.
                </Text>
              )}
            </ScrollView>
          )}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: '#00000099', justifyContent: 'flex-end' },
  sheet: {
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    paddingTop: 14,
    paddingBottom: 30,
    maxHeight: '86%',
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingBottom: 10,
  },
  codeBox: { paddingHorizontal: 18, paddingBottom: 6 },
  label: { fontSize: 11, fontWeight: '800', letterSpacing: 1.2 },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    marginTop: 8,
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  actions: { flexDirection: 'row', gap: 10, paddingHorizontal: 18, paddingTop: 14, flexWrap: 'wrap' },
  btn: { paddingVertical: 11, paddingHorizontal: 16, borderRadius: 12, borderWidth: 1 },
  joinRow: { flexDirection: 'row', gap: 10, paddingHorizontal: 18, paddingTop: 8, alignItems: 'center' },
  input: { flex: 1, borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, fontSize: 16, letterSpacing: 1.5 },
  joinBtn: { paddingVertical: 12, paddingHorizontal: 18, borderRadius: 12, borderWidth: 1 },
});
