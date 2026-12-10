/**
 * SearchScreen — search UI for Anna's Archive.
 */

import { useState, useCallback } from 'react';
import {
  View,
  TextInput,
  Pressable,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
  Text,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { Link } from 'expo-router';
import { ThemedView } from '@/components/themed-view';
import { ThemedText } from '@/components/themed-text';
import { Collapsible } from '@/components/ui/collapsible';
import { ExternalLink } from '@/components/external-link';
import { useTheme } from '@/hooks/use-theme';
import { BottomTabInset, Spacing } from '@/constants/theme';
import { ANNA_MIRRORS } from '@/constants/mirrors';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { getActiveMirror } from '@/services/annas-archive/mirror-store';
import { searchViaWebView } from '@/services/annas-archive/annas-search-service';
import type { SearchResult } from '@/services/annas-archive/annas-search-service';

export interface SearchScreenProps {
  navigation: any;
}

export default function SearchScreen({ navigation }: SearchScreenProps) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');
  const theme = useTheme();
  const safeAreaInsets = useSafeAreaInsets();

  const handleSearch = useCallback(async () => {
    if (!query.trim()) return;

    setIsLoading(true);
    setError('');
    setResults([]);

    try {
      // Discover the currently-active Anna's Archive domain (probes the
      // rotating front-end, persists it for next time). Then run the search
      // against it. Falls back to the static seed list if discovery fails.
      let activeMirror = await getActiveMirror();
      let mirrors = ANNA_MIRRORS;
      if (activeMirror) {
        const m = mirrors.find((x) => x.url === activeMirror);
        mirrors = m ? [m] : mirrors;
      }
      const searchResults = await searchViaWebView(query, {
        maxResults: 20,
        mirrors,
      });
      setResults(searchResults.results ?? []);
      if (!searchResults.results?.length) setResults([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Search failed');
    } finally {
      setIsLoading(false);
    }
  }, [query]);

  return (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={safeAreaInsets.bottom + BottomTabInset + Spacing.six}
    >
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ flexGrow: 1 }}
        contentInsetAdjustmentBehavior="automatic"
      >
        <ThemedView style={styles.container}>
          <ThemedView style={styles.header}>
            <ThemedText type="title">Search Books</ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              Search Anna's Archive for books
            </ThemedText>
          </ThemedView>

          <ThemedView style={styles.searchContainer}>
            <TextInput
              style={styles.input}
              placeholder="Search by title, author, or keyword..."
              value={query}
              onChangeText={setQuery}
              onSubmitEditing={handleSearch}
              returnKeyType="search"
              placeholderTextColor={theme.textSecondary}
            />
            <Pressable
              style={styles.searchButton}
              onPress={handleSearch}
              disabled={!query.trim() || isLoading}
            >
              <ThemedText type="title" themeColor="textSecondary">
                {isLoading ? 'Searching...' : 'Search'}
              </ThemedText>
            </Pressable>
          </ThemedView>

          {error && (
            <ThemedView style={styles.errorContainer}>
              <ThemedText type="small" themeColor="textSecondary">
                {error}
              </ThemedText>
            </ThemedView>
          )}

          {isLoading && (
            <ThemedView style={styles.loadingContainer}>
              <ActivityIndicator size="large" color="#3c87f7" />
            </ThemedView>
          )}

          {!isLoading && results.length > 0 && (
            <ThemedView style={styles.resultsContainer}>
              <ThemedText type="subtitle">Results</ThemedText>
              <ScrollView style={styles.resultsList}>
                {results.map((result, index) => (
                  <Pressable
                    key={index}
                    style={styles.resultItem}
                    onPress={() => {
                      navigation.navigate('BookDetail', {
                        id: result.id,
                        title: result.title,
                        author: result.author,
                        year: result.year,
                        language: result.language,
                        downloadUrl: result.downloadUrl,
                        format: result.format,
                        description: result.description,
                      });
                    }}
                  >
                    <ThemedText type="title" numberOfLines={1}>
                      {result.title}
                    </ThemedText>
                    {result.author && (
                      <ThemedText type="small" themeColor="textSecondary">
                        by {result.author}
                      </ThemedText>
                    )}
                    {result.year && (
                      <ThemedText type="small" themeColor="textSecondary">
                        {result.year}
                      </ThemedText>
                    )}
                  </Pressable>
                ))}
              </ScrollView>
            </ThemedView>
          )}
        </ThemedView>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    padding: Spacing.six,
    gap: Spacing.five,
  },
  header: {
    gap: Spacing.two,
  },
  searchContainer: {
    flexDirection: 'row',
    gap: Spacing.three,
    padding: Spacing.five,
    backgroundColor: 'rgba(0,0,0,0.05)',
    borderRadius: Spacing.three,
  },
  input: {
    flex: 1,
    paddingVertical: Spacing.three,
    paddingHorizontal: Spacing.five,
    backgroundColor: 'transparent',
    color: 'white',
    fontSize: 16,
  },
  searchButton: {
    paddingVertical: Spacing.three,
    paddingHorizontal: Spacing.five,
    backgroundColor: 'rgba(0,0,0,0.05)',
    borderRadius: Spacing.three,
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 80,
  },
  errorContainer: {
    padding: Spacing.five,
    backgroundColor: 'rgba(255,0,0,0.1)',
    borderRadius: Spacing.two,
  },
  loadingContainer: {
    padding: Spacing.five,
    alignItems: 'center',
  },
  resultsContainer: {
    marginTop: Spacing.five,
  },
  resultsList: {
    gap: Spacing.two,
  },
  resultItem: {
    padding: Spacing.five,
    borderRadius: Spacing.two,
    backgroundColor: 'rgba(255,255,255,0.05)',
  },
});
