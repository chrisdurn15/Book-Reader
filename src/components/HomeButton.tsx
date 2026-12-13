// The way back to the home screen, in the same top-left corner on every page.
//
// One control, one meaning: it always goes Home, never "back to the previous thing" — that is what the
// hardware gesture and the screen's own Back affordance are for. Keeping the two separate is why a person
// can trust this corner without reading it.

import { router } from 'expo-router';
import { Pressable, StyleSheet, Text } from 'react-native';

export function HomeButton({ color, onPress }: { color: string; onPress?: () => void }) {
  return (
    <Pressable
      onPress={onPress ?? (() => router.navigate('/'))}
      hitSlop={12}
      accessibilityRole="button"
      accessibilityLabel="Home"
      style={styles.button}
    >
      <Text style={{ color, fontSize: 20, lineHeight: 24 }}>⌂</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { width: 32, height: 32, alignItems: 'flex-start', justifyContent: 'center' },
});
