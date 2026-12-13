// The top-left corner of a page: Home at the top of the app, Back one step in.
//
// The two are deliberately different controls. Home always goes to the main screen; Back always returns to the
// page you came from. A screen showing only Home makes a person lose their place and walk the whole way round
// again, which is what this exists to prevent.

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

/**
 * Back, for every page that is not the main Movies & TV screen.
 *
 * The distinction is the point: home is where you go from the top of the app, back is where you go from one
 * step in. A screen that offers only home forces a person to lose their place and navigate the whole way
 * round again.
 */
export function BackButton({ color, onPress }: { color: string; onPress?: () => void }) {
  return (
    <Pressable
      onPress={onPress ?? (() => router.back())}
      hitSlop={12}
      accessibilityRole="button"
      accessibilityLabel="Back"
      style={styles.button}
    >
      <Text style={{ color, fontSize: 22, lineHeight: 24 }}>‹</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { width: 32, height: 32, alignItems: 'flex-start', justifyContent: 'center' },
});
