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
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useBookSearch } from '@/hooks/useBookSearch';
import { BookResult } from '@/services/bookSearch/types';

export default function BookSearchScreen() {
  const [query, setQuery] = useState('');
  const { results, loading, error, warnings, refresh } = useBookSearch(query);

  return (
    <SafeAreaView style={styles.container}>
      <TextInput
        style={styles.input}
        placeholder="Search LibGen & Z-Library…"
        value={query}
        onChangeText={setQuery}
        autoCorrect={false}
        autoCapitalize="none"
        returnKeyType="search"
      />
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
        ListEmptyComponent={!loading ? <Text style={styles.empty}>No results</Text> : undefined}
        onRefresh={refresh}
        refreshing={loading}
      />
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
