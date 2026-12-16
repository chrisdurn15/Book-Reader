// Playback settings, in one sheet, out of the player's own row.
//
// The row under the video had grown to three controls — an Autoplay switch, an "In background" switch and the party
// button — sitting over the picture. A switch is a *setting*, not a playback control: it is set once and then never
// touched, so it belongs somewhere a person goes on purpose rather than somewhere their thumb passes while watching.
//
// Picture in picture and background audio are one switch on purpose. They are not two features from here: the reason
// to keep a video running when the app is left is to keep watching it in the system's own floating window, and the
// reason to shrink into that window is to keep watching it. Splitting them would offer a state nobody wants —
// audio with no picture, or a PiP window for a video that stops when you leave.
//
// It is on by default (`loadVideoPrefs`), because a person who backgrounds a film mid-scene and comes back to a
// stopped player has lost their place for no reason they chose.

import { Modal, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';

import { videoTheme } from '../constants/videoTheme';

type Props = {
  visible: boolean;
  onClose: () => void;
  autoplay: boolean;
  onAutoplay: (on: boolean) => void;
  /** Background playback *and* picture in picture: one switch, see the note above. */
  background: boolean;
  onBackground: (on: boolean) => void;
};

export function VideoSettingsSheet({ visible, onClose, autoplay, onAutoplay, background, onBackground }: Props) {
  const vt = videoTheme();

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable style={[styles.sheet, { backgroundColor: vt.bg, borderColor: vt.hairline }]} onPress={() => {}}>
          <View style={styles.head}>
            <Text style={{ color: vt.text, fontSize: 18, fontWeight: '800' }}>Playback</Text>
            <Pressable onPress={onClose} hitSlop={12} accessibilityRole="button" accessibilityLabel="Close">
              <Text style={{ color: vt.muted, fontSize: 16, fontWeight: '700' }}>✕</Text>
            </Pressable>
          </View>

          <ScrollView>
            <Row
              label="Picture in picture"
              hint="Leave the app and the film keeps going in the system's floating window. Off stops it instead."
              value={background}
              onChange={onBackground}
            />
            <Row
              label="Autoplay the next episode"
              hint="When one finishes, the next one starts by itself."
              value={autoplay}
              onChange={onAutoplay}
            />

            <Text style={{ color: vt.muted, fontSize: 12, lineHeight: 17, paddingHorizontal: 18, paddingTop: 14 }}>
              Both are remembered per device. Picture in picture also needs a build that carries the native flags —
              the expo-video plugin in app.json — so it is silent in a plain Expo Go install.
            </Text>
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function Row({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint: string;
  value: boolean;
  onChange: (on: boolean) => void;
}) {
  const vt = videoTheme();
  return (
    <View style={[styles.row, { borderColor: vt.hairline }]}>
      <View style={{ flex: 1, paddingRight: 12 }}>
        <Text style={{ color: vt.text, fontSize: 15, fontWeight: '600' }}>{label}</Text>
        <Text style={{ color: vt.muted, fontSize: 12, marginTop: 3, lineHeight: 17 }}>{hint}</Text>
      </View>
      <Switch value={value} onValueChange={onChange} />
    </View>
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
    paddingBottom: 6,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
});
