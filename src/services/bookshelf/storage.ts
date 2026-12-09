/**
 * BookshelfStorage — manages the downloaded books list.
 * Persists books as a JSON file via expo-file-system so they survive app restarts.
 */

import * as FileSystem from 'expo-file-system/legacy';

export interface StoredBook {
  id: string;
  title: string;
  author: string;
  year?: number | null;
  language?: string;
  format?: string;
  description?: string;
  downloadUrl?: string;
  filePath?: string;
  fileSize?: number;
  downloadedAt?: string;
  lastOpened?: string;
  coverUrl?: string;
  status: 'available' | 'downloading' | 'failed';
}

export interface BookshelfStats {
  totalBooks: number;
  availableBooks: number;
  failedBooks: number;
}

const BOOKS_FILE = {
  get uri() {
    return `${FileSystem.documentDirectory || ''}bookshelf.json`;
  },
};

/**
 * Get all stored books.
 */
export async function getBooks(): Promise<StoredBook[]> {
  try {
    const data = await FileSystem.readAsStringAsync(BOOKS_FILE.uri);
    return data ? JSON.parse(data) : [];
  } catch {
    return [];
  }
}

/**
 * Add a book to the bookshelf.
 */
export async function addBook(book: StoredBook): Promise<void> {
  const books = await getBooks();
  // Avoid duplicates by id
  const existingIndex = books.findIndex((b) => b.id === book.id);
  if (existingIndex >= 0) {
    books[existingIndex] = book;
  } else {
    books.push(book);
  }
  await writeAll(books);
}

/**
 * Remove a book from the bookshelf.
 */
export async function removeBook(bookId: string): Promise<void> {
  const books = await getBooks();
  const filtered = books.filter((b) => b.id !== bookId);
  await writeAll(filtered);
}

/**
 * Update a book's status or metadata.
 */
export async function updateBook(id: string, updates: Partial<StoredBook>): Promise<void> {
  const books = await getBooks();
  const index = books.findIndex((b) => b.id === id);
  if (index >= 0) {
    books[index] = { ...books[index], ...updates };
    await writeAll(books);
  }
}

/**
 * Get bookshelf statistics.
 */
export async function getStats(): Promise<BookshelfStats> {
  const books = await getBooks();
  return {
    totalBooks: books.length,
    availableBooks: books.filter((b) => b.status === 'available').length,
    failedBooks: books.filter((b) => b.status === 'failed').length,
  };
}

/**
 * Clear all books from the bookshelf.
 */
export async function clearBookshelf(): Promise<void> {
  await writeAll([]);
}

async function writeAll(books: StoredBook[]): Promise<void> {
  await FileSystem.makeDirectoryAsync(FileSystem.documentDirectory || '.');
  await FileSystem.writeAsStringAsync(BOOKS_FILE.uri, JSON.stringify(books));
}
