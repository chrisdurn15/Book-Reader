// One category, all of it: the screen a rail's "See all" opens.
//
// A rail shows twenty titles because a rail is a shelf, not a list. This screen is the list: the same shelf in
// the same mode, three columns of posters, loading the next page as the person reaches the bottom — so what is
// on screen is always what has actually been asked for, never a thousand cards fetched to show fifty.
//
// The mode travels in the route, so "Top rated on Netflix" opens as the same category the rail was showing; the
// pill repeats here for the same reason it exists there.

import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BackButton } from '../components/HomeButton';
import { RADIUS, SPACE, videoTheme } from '../constants/videoTheme';
import { MODE_LABEL, cycleShelf, deckPage, shelfTitle, type DeckItem, type DeckMode } from '../services/decks';

const COLUMNS = 3;

export default function CategoryScreen() {
  const params = useLocalSearchParams<{ shelf?: string; mode?: string }>();
  const shelf = String(params.shelf ?? '');
  const [mode, setMode] = useState<DeckMode>((params.mode as DeckMode) ?? 'popular');
  const [items, setItems] = useState<DeckItem[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [fetchingMore, setFetchingMore] = useState(false);
  const vt = videoTheme();
  const insets = useSafeAreaInsets();
  const loadingMore = useRef(false);
  const gen = useRef(0);

  const loadPage = useCallback(
    async (nextPage: number, forMode: DeckMode, replace: boolean) => {
      if (!shelf) return;
      const mine = ++gen.current;
      // Only refs here: the first paint's spinner is the initial state, and a setState before the first
      // await would make the effect render twice for nothing.
      if (!replace) {
        loadingMore.current = true;
        setFetchingMore(true);
      }
      try {
        const result = await deckPage(shelf, forMode, nextPage);
        if (mine !== gen.current) return;
        setItems((prev) => {
          if (replace) return result.items;
          const seen = new Set(prev.map((i) => i.id));
          return prev.concat(result.items.filter((i) => !seen.has(i.id)));
        });
        setPage(nextPage);
        setHasMore(result.hasMore);
        setError(result.items.length === 0 && nextPage === 1 ? 'Nothing came back for this category.' : '');
      } catch {
        if (mine === gen.current) setError('Could not load this category.');
      } finally {
        if (mine === gen.current) {
          setLoading(false);
          setFetchingMore(false);
          loadingMore.current = false;
        }
      }
    },
    [shelf],
  );

  // One category, one first page. A mode change replaces the list from `cycleMode` directly, so this does
  // not need `mode` as a dependency and cannot double-load when the pill is tapped.
  useEffect(() => {
    // Deferred by a tick: the fetch sets state when it returns, and starting it inside the effect body would
    // render twice before the first paint.
    const timer = setTimeout(() => void loadPage(1, mode, true), 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadPage]);

  /** The same category in its next mode: a new first page, and the list starts again from the top. */
  async function cycleMode() {
    const next = await cycleShelf(shelf, mode);
    if (!next) return;
    setMode(next.mode);
    setItems(next.items);
    setPage(1);
    setHasMore(next.hasMore);
    setError('');
  }

  const cardWidth = `${100 / COLUMNS - 2}%` as const;

  return (
    <View style={{ flex: 1, backgroundColor: vt.bg, paddingTop: insets.top }}>
      <View style={styles.header}>
        <BackButton color={vt.text} />
        <Text numberOfLines={1} style={{ flex: 1, color: vt.text, fontSize: 17, fontWeight: '700', marginLeft: SPACE.md }}>
          {shelfTitle(shelf, mode)}
        </Text>
        <Pressable
          onPress={() => void cycleMode()}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={'Showing ' + MODE_LABEL[mode] + '. Switch to the next list.'}
          style={[styles.pill, { backgroundColor: vt.surface, borderColor: vt.hairline }]}
        >
          <Text style={{ color: vt.text, fontSize: 12, fontWeight: '700' }}>{MODE_LABEL[mode]}</Text>
          <Text style={{ color: vt.muted, fontSize: 11, marginLeft: 5 }}>›</Text>
        </Pressable>
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={vt.muted} />
        </View>
      ) : (
        <FlatList
          data={items}
          keyExtractor={(item) => item.id}
          numColumns={COLUMNS}
          columnWrapperStyle={{ gap: SPACE.md, paddingHorizontal: SPACE.lg }}
          contentContainerStyle={{ gap: SPACE.lg, paddingBottom: insets.bottom + 32, paddingTop: SPACE.md }}
          // The list grows as it is scrolled: a page is asked for when the end comes into view.
          onEndReachedThreshold={0.8}
          onEndReached={() => {
            if (loadingMore.current || !hasMore || loading) return;
            void loadPage(page + 1, mode, false);
          }}
          renderItem={({ item }) => (
            <Pressable
              onPress={() =>
                // navigate, not push: the videos screen is already behind this one, and stacking a second copy
                // would make Back mean "the same screen again".
                router.navigate({ pathname: '/videos', params: { open: item.id } })
              }
              style={{ width: cardWidth }}
            >
              <View style={[styles.art, { backgroundColor: vt.surface, borderColor: vt.hairline }]}>
                {item.poster ? (
                  <Image source={{ uri: item.poster }} style={{ width: '100%', height: '100%' }} />
                ) : (
                  <Text style={{ color: vt.muted, fontWeight: '800', fontSize: 22 }}>
                    {item.title.slice(0, 2).toUpperCase()}
                  </Text>
                )}
              </View>
              <Text numberOfLines={2} style={{ color: vt.text, fontSize: 12, fontWeight: '600', marginTop: 6 }}>
                {item.title}
              </Text>
              <Text numberOfLines={1} style={{ color: vt.muted, fontSize: 11 }}>
                {[item.year, item.rating ? '★' + item.rating : ''].filter(Boolean).join(' · ')}
              </Text>
            </Pressable>
          )}
          ListFooterComponent={
            <View style={{ paddingVertical: 20 }}>
              {fetchingMore ? <ActivityIndicator color={vt.muted} /> : null}
              {!hasMore && items.length > 0 ? (
                <Text style={{ color: vt.muted, textAlign: 'center', fontSize: 12 }}>
                  That is everything in this list.
                </Text>
              ) : null}
            </View>
          }
          ListEmptyComponent={
            <Text style={{ color: vt.muted, textAlign: 'center', padding: 32 }}>{error || 'Nothing here.'}</Text>
          }
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: SPACE.lg, paddingVertical: SPACE.md },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  pill: { flexDirection: 'row', alignItems: 'center', paddingVertical: 7, paddingHorizontal: 12, borderRadius: 999, borderWidth: 1 },
  art: { width: '100%', aspectRatio: 2 / 3, borderRadius: RADIUS.row - 4, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', borderWidth: 1 },
});
