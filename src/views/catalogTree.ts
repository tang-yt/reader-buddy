import * as vscode from 'vscode';
import type { Chapter } from '../api/types';
import { describeError } from '../errors';
import type { Reader } from '../reader/reader';
import type { LibraryStore } from '../reader/store';
import { createPlaceholder } from './placeholder';

/** 当前书籍的章节目录。 */
export class CatalogTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  private readonly subscriptions: vscode.Disposable[] = [];
  private readonly loading = new Set<string>();
  private readonly failures = new Map<string, string>();

  readonly onDidChangeTreeData = this.changed.event;

  constructor(
    private readonly reader: Reader,
    private readonly store: LibraryStore,
  ) {
    this.subscriptions.push(
      store.onDidChange(() => this.changed.fire()),
      reader.onDidChangeState(() => this.changed.fire()),
    );
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: vscode.TreeItem): vscode.TreeItem[] {
    if (element) {
      return [];
    }

    const book = this.store.getActiveBook();
    if (!book) {
      return [createPlaceholder('还没有打开书籍', undefined, 'reader.search')];
    }

    const failure = this.failures.get(book.id);
    if (failure) {
      return [createPlaceholder('目录加载失败', failure, 'reader.refreshCatalog')];
    }

    const chapters = this.reader.peekChapters(book.id);
    if (!chapters) {
      void this.ensureChapters(book.id);
      return [createPlaceholder('正在加载目录…')];
    }

    const currentId = this.currentChapterId(book.id);
    return chapters.map((chapter) => this.createChapterItem(book.id, chapter, currentId));
  }

  /** 清空失败状态，供“刷新目录”命令调用。 */
  reset(): void {
    this.failures.clear();
    this.changed.fire();
  }

  private createChapterItem(bookId: string, chapter: Chapter, currentId: string | undefined): vscode.TreeItem {
    const isCurrent = chapter.id === currentId;
    const item = new vscode.TreeItem(chapter.title, vscode.TreeItemCollapsibleState.None);

    item.id = `${bookId}/${chapter.id}`;
    item.description = isCurrent ? `${chapter.index} · 阅读中` : String(chapter.index);
    item.contextValue = 'readerBuddy.chapter';
    item.command = {
      command: 'reader.openChapterByRef',
      title: '打开章节',
      arguments: [{ bookId, chapterId: chapter.id }],
    };

    if (isCurrent) {
      item.iconPath = new vscode.ThemeIcon('bookmark');
    } else if (chapter.locked) {
      item.iconPath = new vscode.ThemeIcon('lock');
    }

    return item;
  }

  private currentChapterId(bookId: string): string | undefined {
    const reference = this.reader.currentReference();
    if (reference && reference.bookId === bookId) {
      return reference.chapterId;
    }
    return this.store.getProgress(bookId)?.chapterId;
  }

  private async ensureChapters(bookId: string): Promise<void> {
    if (this.loading.has(bookId)) {
      return;
    }

    this.loading.add(bookId);
    try {
      await this.reader.loadChapters(bookId);
      this.failures.delete(bookId);
    } catch (error) {
      this.failures.set(bookId, describeError(error));
    } finally {
      this.loading.delete(bookId);
      this.changed.fire();
    }
  }

  dispose(): void {
    for (const subscription of this.subscriptions) {
      subscription.dispose();
    }
    this.changed.dispose();
  }
}
