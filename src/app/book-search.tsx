import React, { useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Linking,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useBookSearch } from '@/hooks/useBookSearch';
import { BookResult, BookSource } from '@/services/bookSearch/types';
import { verifyDetailUrl } from '@/services/bookSearch/detailFetcher';

const ALL_SOURCES: { id: BookSource; label: string }[] = [
  { id: 'annas', label: "Anna's" },
  { id: 'libgen', label: 'LibGen' },
  { id: 'zlibrary', label: 'Z-Library' },
];

export default function BookSearchScreen() {
  const [query, setQuery] = useState('');
  const [enabledSources, setEnabledSources] = useState<BookSource[]>([
    'annas',
    'libgen',
    'zlibrary',
  ]);

  const { results, loading, error, warnings, refresh } = useBookSearch(query, {
    sources: enabledSources,
  });

  const toggleSource = (id: BookSource) => {
    setEnabledSources((prev) =>
      prev.includes(id) ? prev.filter((s) => s !== id) : [...prev, id],
    );
  };

  return (
    <SafeAreaView style={styles.container}>
      <TextInput
        style={styles.input}
        placeholder="Search books..."
        value={query}
        onChangeText={setQuery}
        autoCorrect={false}
        autoCapitalize="none"
        returnKeyType="search"
      />
      <View style={styles.toggles}>
        {ALL_SOURCES.map(({ id, label }) => {
          const active = enabledSources.includes(id);
          return (
            <TouchableOpacity
              key={id}
              onPress={() => toggleSource(id)}
              style={[styles.toggle, active && styles.toggleActive]}
            >
              <Text
                style={[
                  styles.toggleText,
                  active && styles.toggleTextActive,
                ]}
              >
                {label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>
      {loading && <ActivityIndicator style={styles.loader} />}
      {error && <Text style={styles.error}>{error}</Text>}
      {warnings.map((w, i) => (
        <Text key={i} style={styles.warning}>
          {w}
        </Text>
      ))}
      <FlatList
        data={results}
        keyExtractor={(item, idx) => `${item.id}-${idx}`}
        renderItem={({ item }) => <BookRow book={item} />}
        ListEmptyComponent={
          !loading ? <Text style={styles.empty}>No results</Text> : undefined
        }
        onRefresh={refresh}
        refreshing={loading}
      />
    </SafeAreaView>
  );
}

function BookRow({ book }: { book: BookResult }) {
  const [verifying, setVerifying] = useState(false);

  const open = async () => {
    if (!book.detailUrl) return;

    setVerifying(true);
    try {
      const result = await verifyDetailUrl(
        book.detailUrl,
        book.source as any,
        10000,
      );

      if (result.isValid && result.downloadUrl) {
        await Linking.openURL(result.downloadUrl);
      } else {
        await Linking.openURL(book.detailUrl);
      }
    } catch (err) {
      Alert.alert('Error', 'Could not verify the link.');
    } finally {
      setVerifying(false);
    }
  };

  return (
    <TouchableOpacity
      style={[styles.row, verifying && styles.rowVerifying]}
      onPress={open}
      disabled={verifying}
    >
      {verifying && <ActivityIndicator style={styles.rowLoader} />}
      <Text style={styles.title} numberOfLines={2}>
        {book.title || 'Untitled'}
      </Text>
      {!!book.author && (
        <Text style={styles.author} numberOfLines={1}>
          {book.author}
        </Text>
      )}
      <Text style={styles.meta}>
        {[book.source, book.year, book.extension, book.size]
          .filter(Boolean)
          .join(' · ')}
      </Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 12 },
  input: {
    borderWidth: 1,
    borderColor: '#ccc',
    borderRadius: 8,
    padding: 10,
    marginBottom: 8,
  },
  toggles: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 8,
    flexWrap: 'wrap',
  },
  toggle: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#ccc',
    backgroundColor: '#f5f5f5',
  },
  toggleActive: {
    backgroundColor: '#007aff',
    borderColor: '#007aff',
  },
  toggleText: { fontSize: 13, color: '#333' },
  toggleTextActive: { color: '#fff', fontWeight: '600' },
  loader: { marginVertical: 12 },
  error: { color: 'crimson', marginBottom: 8 },
  warning: { color: '#a86a00', fontSize: 12, marginBottom: 4 },
  empty: { textAlign: 'center', marginTop: 24, color: '#888' },
  row: {
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: '#ddd',
  },
  rowVerifying: {
    backgroundColor: '#f0f0f0',
  },
  rowLoader: {
    position: 'absolute',
    right: 10,
    top: 10,
  },
  title: { fontSize: 15, fontWeight: '600' },
  author: { fontSize: 13, color: '#444', marginTop: 2 },
  meta: { fontSize: 11, color: '#888', marginTop: 4 },
});

    </SafeAreaView>
  );
}

function BookRow({ book }: { book: BookResult }) {
  const open = () => {
    if (book.detailUrl) void Linking.openURL(book.detailUrl);
  };
  return (
    <TouchableOpacity style={styles.row} onPress={open}>
      <Text style={styles.title} numberOfLines={2}>
        {book.title || 'Untitled'}
      </Text>
      {!!book.author && (
        <Text style={styles.author} numberOfLines={1}>
          {book.author}
        </Text>
      )}
      <Text style={styles.meta}>
        {[book.source, book.year, book.extension, book.size]
          .filter(Boolean)
          .join(' · ')}
      </Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 12 },
  input: {
    borderWidth: 1,
    borderColor: '#ccc',
    borderRadius: 8,
    padding: 10,
    marginBottom: 8,
  },
  toggles: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 8,
    flexWrap: 'wrap',
  },
  toggle: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#ccc',
    backgroundColor: '#f5f5f5',
  },
  toggleActive: {
    backgroundColor: '#007aff',
    borderColor: '#007aff',
  },
  toggleText: { fontSize: 13, color: '#333' },
  toggleTextActive: { color: '#fff', fontWeight: '600' },
  loader: { marginVertical: 12 },
  error: { color: 'crimson', marginBottom: 8 },
  warning: { color: '#a86a00', fontSize: 12, marginBottom: 4 },
  empty: { textAlign: 'center', marginTop: 24, color: '#888' },
  row: {
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: '#ddd',
  },
  title: { fontSize: 15, fontWeight: '600' },
  author: { fontSize: 13, color: '#444', marginTop: 2 },
  meta: { fontSize: 11, color: '#888', marginTop: 4 },
});
