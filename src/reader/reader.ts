import * as vscode from 'vscode';
import type { Book, Chapter, ChapterRender } from '../api/types';
import { NovelError, describeError, isCancellation } from '../errors';
import { logInfo, logWarn } from '../logger';
import type { SourceRegistry } from '../sources/registry';
import { toAbortSignal, withProgress } from '../ui/progress';
import type { LibraryStore } from './store';

const DIRECTORY_TTL_MS = 10 * 60 * 1000;

export interface ChapterRef {
  readonly bookId: string;
  readonly chapterId: string;
}

/** 负责展示的阅读面板，Reader 只把渲染结果交给它。 */
export interface ChapterRenderer {
  show(
    book: Book | undefined,
    chapter: Chapter,
    chapters: readonly Chapter[],
    render: ChapterRender,
    token?: vscode.CancellationToken,
  ): Promise<void>;
  showMessage(message: string): void;
}

export interface ReaderDeps {
  readonly sources: SourceRegistry;
  readonly store: LibraryStore;
  readonly renderer: ChapterRenderer;
}

interface DirectoryEntry {
  readonly chapters: Chapter[];
  readonly fetchedAt: number;
}

interface CatalogItem extends vscode.QuickPickItem {
  readonly chapter: Chapter;
}

export interface PickChapterOptions {
  readonly title: string;
  readonly placeholder: string;
  readonly current: string;
}

/** 阅读核心：目录加载、章节切换与阅读进度记录，书源细节由 SourceRegistry 负责。 */
export class Reader implements vscode.Disposable {
  private readonly directories = new Map<string, DirectoryEntry>();
  private readonly directoryTasks = new Map<string, Promise<Chapter[]>>();
  private readonly stateChanged = new vscode.EventEmitter<void>();
  private current?: ChapterRef;

  readonly onDidChangeState = this.stateChanged.event;

  constructor(private readonly deps: ReaderDeps) {}

  async loadChapters(bookId: string, token?: vscode.CancellationToken): Promise<Chapter[]> {
    const cached = this.directories.get(bookId);
    if (cached && Date.now() - cached.fetchedAt < DIRECTORY_TTL_MS) {
      return cached.chapters;
    }

    const pending = this.directoryTasks.get(bookId);
    if (pending) {
      return pending;
    }

    const source = this.sourceFor(bookId);
    const task = source
      .directory(bookId, toAbortSignal(token))
      .then((chapters) => {
        this.directories.set(bookId, { chapters, fetchedAt: Date.now() });
        this.stateChanged.fire();
        return chapters;
      })
      .finally(() => this.directoryTasks.delete(bookId));

    this.directoryTasks.set(bookId, task);
    return task;
  }

  peekChapters(bookId: string): Chapter[] | undefined {
    return this.directories.get(bookId)?.chapters;
  }

  async openBook(book: Book): Promise<void> {
    await withProgress(`正在打开《${book.name}》…`, async (token) => {
      await this.deps.store.rememberBook(book);
      const chapters = await this.loadChapters(book.id, token);
      if (chapters.length === 0) {
        throw new NovelError('not-found', '这本书没有可读章节。');
      }

      const progress = this.deps.store.getProgress(book.id);
      const resume = progress ? chapters.find((chapter) => chapter.id === progress.chapterId) : undefined;
      await this.showChapter(book, resume ?? chapters[0], chapters, token);
    });
  }

  async openChapter(bookId: string, chapterId: string): Promise<void> {
    await withProgress('正在加载章节…', async (token) => {
      const chapters = await this.loadChapters(bookId, token);
      const chapter = chapters.find((item) => item.id === chapterId);
      if (!chapter) {
        throw new NovelError('not-found', '目录中找不到该章节，可能已被删除或文件已变更。');
      }
      await this.showChapter(this.requireBook(bookId), chapter, chapters, token);
    });
  }

  async nextChapter(): Promise<void> {
    await this.shiftChapter(1);
  }

  async prevChapter(): Promise<void> {
    await this.shiftChapter(-1);
  }

  async resumeReading(): Promise<void> {
    const latest = this.deps.store.getLatestProgress();
    if (latest) {
      await this.openChapter(latest.bookId, latest.chapterId);
      return;
    }

    const book = await this.pickBook();
    if (book) {
      await this.openBook(book);
    }
  }

  async openCatalog(): Promise<void> {
    const reference = this.currentReference();
    if (!reference) {
      await this.resumeReading();
      return;
    }

    const chapters = await withProgress('正在加载目录…', (token) => this.loadChapters(reference.bookId, token));
    const book = this.deps.store.getBook(reference.bookId);
    const items: CatalogItem[] = chapters.map((chapter) => ({
      label: chapter.title,
      description: `第 ${chapter.index} 章`,
      chapter,
    }));

    const picked = await pickChapter(items, {
      title: book ? `《${book.name}》目录` : '目录',
      placeholder: `共 ${chapters.length} 章，输入关键字可筛选`,
      current: reference.chapterId,
    });
    if (!picked) {
      return;
    }

    await this.openChapter(reference.bookId, picked.chapter.id);
  }

  async reloadCurrentChapter(): Promise<void> {
    const reference = this.currentReference();
    if (!reference) {
      void vscode.window.showInformationMessage('当前没有正在阅读的章节。');
      return;
    }

    this.directories.delete(reference.bookId);
    await this.openChapter(reference.bookId, reference.chapterId);
  }

  /** 连续滚动时按需取某一章的渲染结果。 */
  async loadChapterRender(
    bookId: string,
    chapterId: string,
  ): Promise<{ chapter: Chapter; render: ChapterRender } | undefined> {
    const chapters = this.peekChapters(bookId) ?? (await this.loadChapters(bookId));
    const chapter = chapters.find((item) => item.id === chapterId);
    if (!chapter) {
      return undefined;
    }

    try {
      return { chapter, render: await this.sourceFor(bookId).render(bookId, chapter) };
    } catch (error) {
      logWarn(`预取章节失败：${describeError(error)}`);
      return undefined;
    }
  }

  /** 滚动到某章时同步阅读进度。 */
  async trackVisibleChapter(bookId: string, chapterId: string): Promise<void> {
    if (this.current?.bookId === bookId && this.current.chapterId === chapterId) {
      return;
    }

    const chapters = this.peekChapters(bookId);
    const book = this.deps.store.getBook(bookId);
    const chapter = chapters?.find((item) => item.id === chapterId);
    if (!book || !chapters || !chapter) {
      return;
    }

    this.current = { bookId, chapterId };
    await this.deps.store.saveProgress(book, chapter, chapters.length, chapter.locked);
    this.stateChanged.fire();
  }

  async refreshCatalog(): Promise<void> {
    const reference = this.currentReference();
    if (!reference) {
      return;
    }
    this.directories.delete(reference.bookId);
    await this.loadChapters(reference.bookId);
  }

  currentReference(): ChapterRef | undefined {
    if (this.current) {
      return this.current;
    }
    const latest = this.deps.store.getLatestProgress();
    return latest ? { bookId: latest.bookId, chapterId: latest.chapterId } : undefined;
  }

  dispose(): void {
    this.stateChanged.dispose();
  }

  private async showChapter(
    book: Book,
    chapter: Chapter,
    chapters: readonly Chapter[],
    token?: vscode.CancellationToken,
  ): Promise<void> {
    this.current = { bookId: book.id, chapterId: chapter.id };
    await this.deps.store.saveProgress(book, chapter, chapters.length, chapter.locked);
    this.stateChanged.fire();

    try {
      const render = await this.sourceFor(book.id).render(book.id, chapter, toAbortSignal(token));
      await this.deps.renderer.show(book, chapter, chapters, render, token);
    } catch (error) {
      if (isCancellation(error)) {
        return;
      }
      logWarn(`加载章节失败：${describeError(error)}`);
      this.deps.renderer.showMessage(describeError(error));
    }
  }

  private async shiftChapter(delta: number): Promise<void> {
    const reference = this.currentReference();
    if (!reference) {
      void vscode.window.showInformationMessage('当前没有正在阅读的章节，请先打开一本书。');
      return;
    }

    await withProgress('正在切换章节…', async (token) => {
      const chapters = await this.loadChapters(reference.bookId, token);
      const index = chapters.findIndex((chapter) => chapter.id === reference.chapterId);
      const target = index < 0 ? undefined : chapters[index + delta];

      if (!target) {
        vscode.window.setStatusBarMessage(delta > 0 ? '已经是最后一章了' : '已经是第一章了', 3000);
        return;
      }

      logInfo(`切换章节：${reference.bookId} -> ${target.id}`);
      await this.showChapter(this.requireBook(reference.bookId), target, chapters, token);
    });
  }

  private sourceFor(bookId: string) {
    return this.deps.sources.resolve(this.deps.store.getBook(bookId)?.sourceId);
  }

  private requireBook(bookId: string): Book {
    const book = this.deps.store.getBook(bookId);
    if (book) {
      return book;
    }
    throw new NovelError('not-found', '本地没有这本书的信息，请重新从搜索或历史打开。');
  }

  private async pickBook(): Promise<Book | undefined> {
    const entries = this.deps.store.getHistory();
    if (entries.length === 0) {
      await vscode.commands.executeCommand('reader.search');
      return undefined;
    }

    const picked = await vscode.window.showQuickPick(
      entries.map((entry) => ({
        label: entry.book.name,
        description: entry.book.author,
        detail: `读到 ${entry.progress.chapterTitle}`,
        book: entry.book,
      })),
      { title: '阅读历史', placeHolder: '选择要阅读的书籍', matchOnDescription: true },
    );

    return picked?.book;
  }
}

/** 用可筛选的 QuickPick 展示目录，并默认选中当前章。 */
export function pickChapter(
  items: readonly CatalogItem[],
  options: PickChapterOptions,
): Promise<CatalogItem | undefined> {
  const quickPick = vscode.window.createQuickPick<CatalogItem>();
  quickPick.title = options.title;
  quickPick.placeholder = options.placeholder;
  quickPick.matchOnDescription = true;
  quickPick.items = [...items];

  const current = items.find((item) => item.chapter.id === options.current);
  if (current) {
    quickPick.activeItems = [current];
  }

  return new Promise<CatalogItem | undefined>((resolve) => {
    quickPick.onDidAccept(() => {
      resolve(quickPick.selectedItems[0] ?? quickPick.activeItems[0]);
      quickPick.hide();
    });
    quickPick.onDidHide(() => {
      resolve(undefined);
      quickPick.dispose();
    });
    quickPick.show();
  });
}
