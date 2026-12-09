/**
 * BookDetailScreen — displays book info and download options.
 */

import { useState } from 'react';
import {
  View,
  Pressable,
  StyleSheet,
  ActivityIndicator,
  Text,
  ScrollView,
} from 'react-native';
import { ThemedView } from '@/components/themed-view';
import { ThemedText } from '@/components/themed-text';
import { ExternalLink } from '@/components/external-link';
import { useTheme } from '@/hooks/use-theme';
import { Spacing } from '@/constants/theme';
import { downloadBook, getDownloadStats } from '@/services/annas-archive/download-manager';
import type { DownloadProgress } from '@/services/annas-archive/download-manager';

export interface BookDetailScreenProps {
  navigation: any;
  route: any;
}

export default function BookDetailScreen({ navigation, route }: BookDetailScreenProps) {
  const theme = useTheme();
  const { id, title, author, year, language, downloadUrl, format, description } =
    route?.params ?? {};

  const [progress, setProgress] = useState<DownloadProgress | null>(null);
  const [isDownloading, setIsDownloading] = useState(false);
  const [error, setError] = useState('');
  const [stats, setStats] = useState({ totalDownloads: 0 });

  const handleDownload = async () => {
    if (!downloadUrl) return;

    setIsDownloading(true);
    setError('');
    setProgress(null);

    try {
      const result = await downloadBook(downloadUrl, {
        fileName: title?.replace(/[^a-zA-Z0-9\s]/g, '_') || 'book',
        directory: undefined, // Use default
      });

      if (result.success) {
        setProgress(result.progress ?? null);
        // Update stats
        const updatedStats = await getDownloadStats();
        setStats(updatedStats);
      } else {
        setError(result.error || 'Download failed');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Download failed');
    } finally {
      setIsDownloading(false);
    }
  };

  if (!title) {
    return (
      <ThemedView style={styles.container}>
        <ThemedText type="small" themeColor="textSecondary">
          Book details not available
        </ThemedText>
      </ThemedView>
    );
  }

  return (
    <ScrollView style={styles.container} contentInsetAdjustmentBehavior="automatic">
      <ThemedView style={styles.content}>
        <ThemedView style={styles.header}>
          <ThemedText type="title" numberOfLines={1}>
            {title}
          </ThemedText>
        </ThemedView>

        {author && (
          <ThemedView style={styles.metaRow}>
            <ThemedText type="small" themeColor="textSecondary">
              Author: {author}
            </ThemedText>
          </ThemedView>
        )}

        {year && (
          <ThemedView style={styles.metaRow}>
            <ThemedText type="small" themeColor="textSecondary">
              Year: {year}
            </ThemedText>
          </ThemedView>
        )}

        {language && (
          <ThemedView style={styles.metaRow}>
            <ThemedText type="small" themeColor="textSecondary">
              Language: {language}
            </ThemedText>
          </ThemedView>
        )}

        {format && (
          <ThemedView style={styles.metaRow}>
            <ThemedText type="small" themeColor="textSecondary">
              Format: {format}
            </ThemedText>
          </ThemedView>
        )}

        {description && (
          <ThemedView style={styles.description}>
            <ThemedText type="small">{description}</ThemedText>
          </ThemedView>
        )}

        <ThemedView style={styles.downloadSection}>
          <ThemedText type="subtitle">Download</ThemedText>
          <Pressable
            style={styles.downloadButton}
            onPress={handleDownload}
            disabled={isDownloading}
          >
            <ThemedText type="title" themeColor="textSecondary">
              {isDownloading ? 'Downloading...' : 'Download Book'}
            </ThemedText>
          </Pressable>
        </ThemedView>

        {progress && (
          <ThemedView style={styles.progressContainer}>
            <ThemedText type="small">
              Progress: {Math.round(progress.percent)}%
            </ThemedText>
            {progress.etaMs > 0 && (
              <ThemedText type="small" themeColor="textSecondary">
                ETA: {Math.round(progress.etaMs / 60000)} minutes
              </ThemedText>
            )}
          </ThemedView>
        )}

        {error && (
          <ThemedView style={styles.errorContainer}>
            <ThemedText type="small" themeColor="textSecondary">
              {error}
            </ThemedText>
          </ThemedView>
        )}

        <ThemedView style={styles.footer}>
          <ThemedText type="small" themeColor="textSecondary">
            Total downloads: {stats.totalDownloads}
          </ThemedText>
        </ThemedView>
      </ThemedView>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  content: {
    padding: Spacing.six,
    gap: Spacing.five,
  },
  header: {
    marginBottom: Spacing.two,
  },
  metaRow: {
    paddingVertical: Spacing.two,
  },
  description: {
    padding: Spacing.five,
    backgroundColor: 'rgba(0,0,0,0.05)',
    borderRadius: Spacing.two,
  },
  downloadSection: {
    marginTop: Spacing.five,
    padding: Spacing.five,
    backgroundColor: 'rgba(0,0,0,0.05)',
    borderRadius: Spacing.two,
  },
  downloadButton: {
    padding: Spacing.five,
    backgroundColor: 'rgba(0,0,0,0.05)',
    borderRadius: Spacing.two,
    alignItems: 'center',
  },
  progressContainer: {
    padding: Spacing.five,
    backgroundColor: 'rgba(0,0,0,0.05)',
    borderRadius: Spacing.two,
  },
  errorContainer: {
    padding: Spacing.five,
    backgroundColor: 'rgba(255,0,0,0.1)',
    borderRadius: Spacing.two,
  },
  footer: {
    marginTop: Spacing.five,
    paddingTop: Spacing.five,
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.1)',
  },
});
