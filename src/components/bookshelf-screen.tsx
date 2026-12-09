/**
 * BookshelfScreen — displays all downloaded books in a grid.
 * Tapping a book opens the reader.
 */

import { useState, useCallback } from 'react';
import {
  View,
  Pressable,
  ScrollView,
  StyleSheet,
  RefreshControl,
  Image,
  Platform,
  Text,
} from 'react-native';
import { Link } from 'expo-router';
import { ThemedView } from '@/components/themed-view';
import { ThemedText } from '@/components/themed-text';
import { useTheme } from '@/hooks/use-theme';
import { Spacing, BottomTabInset } from '@/constants/theme';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { getBooks, removeBook, updateBook } from '@/services/bookshelf/storage';
import type { StoredBook } from '@/services/bookshelf/storage';

export interface BookshelfScreenProps {
  navigation: any;
}

const PLACEHOLDER_COVER =
  'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="200" height="300"%3E%3Crect fill="%23333" width="200" height="300"/%3E%3Ctext x="50%25" y="50%25" dominant-baseline="middle" text-anchor="middle" fill="%23666" font-size="14"%3EBook Cover%3C/text%3E%3C/svg%3E';

export default function BookshelfScreen({ navigation }: BookshelfScreenProps) {
  const theme = useTheme();
  const safeAreaInsets = useSafeAreaInsets();
  const [books, setBooks] = useState<StoredBook[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState<StoredBook | null>(null);

  const loadBooks = useCallback(async () => {
    const data = await getBooks();
    setBooks(data);
  }, []);

  const handleRefresh = useCallback(async () => {
    setIsRefreshing(true);
    await loadBooks();
    setIsRefreshing(false);
  }, [loadBooks]);

  const handleRemoveBook = useCallback(async (book: StoredBook) => {
    if (!showDeleteConfirm) return;
    try {
      await removeBook(book.id);
      setShowDeleteConfirm(null);
      await loadBooks();
    } catch {
      // Silently ignore
    }
  }, [showDeleteConfirm, loadBooks]);

  const filteredBooks = books.filter((book) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      book.title.toLowerCase().includes(q) ||
      book.author.toLowerCase().includes(q)
    );
  });

  const stats = {
    total: books.length,
    available: books.filter((b) => b.status === 'available').length,
    failed: books.filter((b) => b.status === 'failed').length,
  };

  if (books.length === 0) {
    return (
      <ThemedView style={styles.container}>
        <ThemedView style={styles.container}>
          <ThemedText type="title">
            No books yet
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Search for books and download them to see them here.
          </ThemedText>
        </ThemedView>
      </ThemedView>
    );
  }

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      contentInsetAdjustmentBehavior="automatic"
      refreshControl={
        <RefreshControl refreshing={isRefreshing} onRefresh={handleRefresh} tintColor="#3c87f7" />
      }
    >
      <ThemedView style={styles.header}>
        <ThemedText type="title">Bookshelf</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          {stats.total} book{stats.total !== 1 ? 's' : ''} ·{' '}
          {stats.available} available · {stats.failed} failed
        </ThemedText>
      </ThemedView>

      <ThemedView style={styles.searchContainer}>
        <Pressable
          style={styles.searchInput}
          onPress={() => setSearchQuery('')}
        >
          <View style={{ flex: 1, borderWidth: 1, borderColor: '#ccc', borderRadius: 8, paddingHorizontal: 12 }}>
            <Text>{searchQuery || 'Search books...'}</Text>
          </View>
        </Pressable>
      </ThemedView>

      <ThemedView style={styles.grid}>
        {filteredBooks.map((book) => (
          <BookCard
            key={book.id}
            book={book}
            onPress={() => {
              navigation.navigate('Reader', {
                bookPath: book.filePath ?? '',
                title: book.title,
                author: book.author,
              });
            }}
            onDelete={() => setShowDeleteConfirm(book)}
          />
        ))}
      </ThemedView>

      {showDeleteConfirm && (
        <ThemedView style={styles.deleteOverlay}>
          <ThemedView style={styles.deletePanel}>
            <ThemedText type="subtitle">
              Remove "{showDeleteConfirm.title}"?
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              This will remove the book from your bookshelf.
            </ThemedText>
            <ThemedView style={styles.deleteButtons}>
              <Pressable
                style={styles.deleteButton}
                onPress={() => handleRemoveBook(showDeleteConfirm)}
              >
                <ThemedText type="title">
                  Remove
                </ThemedText>
              </Pressable>
              <Pressable
                style={styles.cancelButton}
                onPress={() => setShowDeleteConfirm(null)}
              >
                <ThemedText type="title" themeColor="textSecondary">
                  Cancel
                </ThemedText>
              </Pressable>
            </ThemedView>
          </ThemedView>
        </ThemedView>
      )}
    </ScrollView>
  );
}

function BookCard({
  book,
  onPress,
  onDelete,
}: {
  book: StoredBook;
  onPress: () => void;
  onDelete: () => void;
}) {
  const theme = useTheme();

  return (
    <Pressable onPress={onPress}>
      <ThemedView style={styles.card}>
        <ThemedView style={styles.coverContainer}>
          <Image
            source={{ uri: book.coverUrl ?? PLACEHOLDER_COVER }}
            style={styles.cover}
            resizeMode="cover"
          />
          <ThemedView style={styles.statusDot}>
            {book.status === 'available' && (
              <View style={[styles.dot, styles.dotAvailable]} />
            )}
            {book.status === 'failed' && (
              <View style={[styles.dot, styles.dotFailed]} />
            )}
            {book.status === 'downloading' && (
              <View style={[styles.dot, styles.dotDownloading]} />
            )}
          </ThemedView>
        </ThemedView>

        <ThemedView style={styles.cardContent}>
          <ThemedText type="title" numberOfLines={2}>
            {book.title}
          </ThemedText>
          {book.author && (
            <ThemedText type="small" themeColor="textSecondary">
              {book.author}
            </ThemedText>
          )}
          {book.year && (
            <ThemedText type="small" themeColor="textSecondary">
              {book.year.toString()}
            </ThemedText>
          )}
          {book.format && (
            <ThemedText type="small" themeColor="textSecondary">
              {book.format}
            </ThemedText>
          )}
        </ThemedView>

        <ThemedView style={styles.cardActions}>
          <Pressable
            style={styles.deleteButton}
            onPress={(e) => {
              e.stopPropagation();
              onDelete();
            }}
          >
            <ThemedText type="small" themeColor="textSecondary">
              Remove
            </ThemedText>
          </Pressable>
        </ThemedView>
      </ThemedView>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  content: {
    padding: Spacing.six,
    paddingTop: Spacing.six + BottomTabInset,
  },
  header: {
    marginBottom: Spacing.two,
    gap: Spacing.one,
  },
  searchContainer: {
    marginBottom: Spacing.three,
  },
  searchInput: {
    padding: Spacing.five,
    backgroundColor: 'rgba(0,0,0,0.05)',
    borderRadius: Spacing.three,
    color: 'white',
    fontSize: 16,
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.three,
  },
  card: {
    width: '48%',
    backgroundColor: 'rgba(0,0,0,0.05)',
    borderRadius: Spacing.three,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.05)',
  },
  coverContainer: {
    position: 'relative',
    aspectRatio: 2 / 3,
    backgroundColor: 'rgba(0,0,0,0.2)',
  },
  cover: {
    width: '100%',
    height: '100%',
  },
  statusDot: {
    position: 'absolute',
    top: 8,
    right: 8,
    width: 10,
    height: 10,
  },
  dot: {
    borderRadius: 5,
    width: 10,
    height: 10,
  },
  dotAvailable: {
    backgroundColor: '#4ade80',
  },
  dotFailed: {
    backgroundColor: '#f87171',
  },
  dotDownloading: {
    backgroundColor: '#fbbf24',
  },
  cardContent: {
    padding: Spacing.three,
    gap: Spacing.one,
  },
  cardActions: {
    padding: Spacing.two,
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  deleteButton: {
    paddingVertical: Spacing.one,
    paddingHorizontal: Spacing.two,
    backgroundColor: 'rgba(255,0,0,0.1)',
    borderRadius: Spacing.one,
  },
  deleteOverlay: {
    position: 'absolute',
    inset: 0,
    backgroundColor: 'rgba(0,0,0,0.6)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  deletePanel: {
    backgroundColor: 'rgba(0,0,0,0.85)',
    padding: Spacing.six,
    borderRadius: Spacing.three,
    gap: Spacing.two,
    minWidth: 200,
  },
  deleteButtons: {
    flexDirection: 'row',
    gap: Spacing.three,
  },
  cancelButton: {
    paddingVertical: Spacing.three,
    paddingHorizontal: Spacing.five,
    borderRadius: Spacing.two,
  },
});
