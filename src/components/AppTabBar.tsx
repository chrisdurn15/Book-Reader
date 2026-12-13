// The app shell's bottom bar: Books, Find, Movies & TV.
//
// One bar, drawn by whichever screen is in front, so the app reads as three places rather than as a menu of
// buttons. It is deliberately not a navigator of its own: "Find books" lives inside the Books screen as a
// panel, so the bar's middle item opens that panel rather than a route. That keeps a 3,600-line screen from
// having to be split to gain a tab bar, and behaves identically to the person using it.
//
// Glyphs are plain text, not an icon font: the app ships no icon family for this, and three monochrome marks
// at this size are indistinguishable from a set. The labels carry the meaning anyway.

import { router } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export type AppTab = 'books' | 'find' | 'videos';

const ITEMS: { key: AppTab; label: string; glyph: string }[] = [
  { key: 'books', label: 'Books', glyph: '▤' },
  { key: 'find', label: 'Find', glyph: '⌕' },
  { key: 'videos', label: 'Movies & TV', glyph: '▷' },
];

export const TAB_BAR_HEIGHT = 54;

type Palette = {
  bg: string;
  text: string;
  muted: string;
  accent: string;
  hairline: string;
};

export function AppTabBar({ active, palette }: { active: AppTab; palette: Palette }) {
  const insets = useSafeAreaInsets();

  function go(tab: AppTab) {
    if (tab === active) return;
    // navigate, not push: switching places should not pile the same screen up in the history, or Back
    // stops meaning "up" and starts meaning "through every tab you tried".
    if (tab === 'videos') {
      router.navigate('/videos');
      return;
    }
    // Books and Find are the same screen: Find is a panel on it, which is why the bar can switch to it
    // without a route of its own.
    router.navigate(tab === 'find' ? { pathname: '/', params: { panel: 'search' } } : { pathname: '/' });
  }

  return (
    <View
      style={[
        styles.bar,
        {
          backgroundColor: palette.bg,
          borderTopColor: palette.hairline,
          paddingBottom: insets.bottom,
        },
      ]}
    >
      {ITEMS.map((item) => {
        const on = item.key === active;
        return (
          <Pressable
            key={item.key}
            onPress={() => go(item.key)}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            accessibilityLabel={item.label}
            style={styles.item}
          >
            <Text style={{ color: on ? palette.accent : palette.muted, fontSize: 17, lineHeight: 20 }}>
              {item.glyph}
            </Text>
            <Text
              numberOfLines={1}
              style={{
                color: on ? palette.accent : palette.muted,
                fontSize: 11,
                fontWeight: on ? '700' : '600',
                marginTop: 2,
              }}
            >
              {item.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 8,
  },
  item: { flex: 1, alignItems: 'center', justifyContent: 'center', height: TAB_BAR_HEIGHT - 8 },
});
