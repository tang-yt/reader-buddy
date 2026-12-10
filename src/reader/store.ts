import * as vscode from 'vscode';
import type { Book, Chapter } from '../api/types';

export interface ReadingProgress {
  readonly bookId: string;
  readonly chapterId: string;
  readonly chapterTitle: string;
  readonly chapterIndex: number;
  readonly chapterTotal: number;
  readonly updatedAt: number;
  /** 本次读到的是 SVIP 试读章节。 */
  readonly previewOnly?: boolean;
}

export interface HistoryEntry {
  readonly book: Book;
  readonly progress: ReadingProgress;
}

const BOOKS_KEY = 'readerBuddy.books';
const PROGRESS_KEY = 'readerBuddy.progress';
const ACTIVE_BOOK_KEY = 'readerBuddy.activeBookId';
const LEGACY_KEYS = {
  books: 'fanqie.books',
  progress: 'fanqie.progress',
  activeBookId: 'fanqie.activeBookId',
} as const;
const MAX_HISTORY = 50;

/** 把旧版本（fanqie.*）的数据搬到新 key，只在新 key 为空时执行一次。 */
export async function migrateLegacyState(state: vscode.Memento): Promise<void> {
  if (state.get<unknown>(BOOKS_KEY, undefined) !== undefined) {
    return;
  }

  const books = state.get<unknown>(LEGACY_KEYS.books, undefined);
  const progress = state.get<unknown>(LEGACY_KEYS.progress, undefined);
  const activeBookId = state.get<string | undefined>(LEGACY_KEYS.activeBookId, undefined);
  if (books === undefined && progress === undefined) {
    return;
  }

  await state.update(BOOKS_KEY, books ?? []);
  await state.update(PROGRESS_KEY, progress ?? {});
  if (activeBookId) {
    await state.update(ACTIVE_BOOK_KEY, activeBookId);
  }
}

/** 阅读历史与进度，持久化在 globalState 中。 */
export class LibraryStore implements vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;

  constructor(private readonly state: vscode.Memento) {}

  getBook(bookId: string): Book | undefined {
    return this.readBooks().find((book) => book.id === bookId);
  }

  getActiveBook(): Book | undefined {
    const bookId = this.state.get<string | undefined>(ACTIVE_BOOK_KEY, undefined);
    return bookId ? this.getBook(bookId) : undefined;
  }

  getProgress(bookId: string): ReadingProgress | undefined {
    return this.readProgressMap()[bookId];
  }

  getLatestProgress(): ReadingProgress | undefined {
    const all = Object.values(this.readProgressMap());
    return all.length === 0
      ? undefined
      : all.reduce((latest, current) => (current.updatedAt >= latest.updatedAt ? current : latest));
  }

  /** 历史列表：按最近阅读时间倒序。 */
  getHistory(): HistoryEntry[] {
    const progress = this.readProgressMap();
    return this.readBooks()
      .map((book) => ({ book, progress: progress[book.id] }))
      .filter((entry): entry is HistoryEntry => entry.progress !== undefined)
      .sort((left, right) => right.progress.updatedAt - left.progress.updatedAt);
  }

  async rememberBook(book: Book): Promise<void> {
    const others = this.readBooks().filter((record) => record.id !== book.id);
    await this.state.update(BOOKS_KEY, [book, ...others].slice(0, MAX_HISTORY));
  }

  async saveProgress(book: Book, chapter: Chapter, chapterTotal: number, previewOnly = false): Promise<void> {
    await this.rememberBook(book);

    const progress: ReadingProgress = {
      bookId: book.id,
      chapterId: chapter.id,
      chapterTitle: chapter.title,
      chapterIndex: chapter.index,
      chapterTotal,
      updatedAt: Date.now(),
      previewOnly,
    };

    await this.state.update(PROGRESS_KEY, { ...this.readProgressMap(), [book.id]: progress });
    await this.setActiveBook(book.id);
  }

  async setActiveBook(bookId: string): Promise<void> {
    if (this.state.get<string | undefined>(ACTIVE_BOOK_KEY, undefined) === bookId) {
      return;
    }
    await this.state.update(ACTIVE_BOOK_KEY, bookId);
  }

  async removeBook(bookId: string): Promise<void> {
    await this.state.update(
      BOOKS_KEY,
      this.readBooks().filter((book) => book.id !== bookId),
    );

    const progress = { ...this.readProgressMap() };
    delete progress[bookId];
    await this.state.update(PROGRESS_KEY, progress);

    if (this.state.get<string | undefined>(ACTIVE_BOOK_KEY, undefined) === bookId) {
      await this.state.update(ACTIVE_BOOK_KEY, undefined);
    }

    this.changed.fire();
  }

  dispose(): void {
    this.changed.dispose();
  }

  private readBooks(): Book[] {
    return this.state.get<Book[]>(BOOKS_KEY, []);
  }

  private readProgressMap(): Record<string, ReadingProgress> {
    return this.state.get<Record<string, ReadingProgress>>(PROGRESS_KEY, {});
  }
}
