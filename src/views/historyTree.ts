import * as vscode from 'vscode';
import type { HistoryEntry, LibraryStore } from '../reader/store';
import type { SourceRegistry } from '../sources/registry';

/** 阅读历史：每本书一行，点进去回到当时读到的章节。 */
export class HistoryTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  private readonly storeSubscription: vscode.Disposable;

  readonly onDidChangeTreeData = this.changed.event;

  constructor(
    private readonly store: LibraryStore,
    private readonly sources: SourceRegistry,
  ) {
    this.storeSubscription = store.onDidChange(() => this.changed.fire());
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: vscode.TreeItem): vscode.TreeItem[] {
    if (element) {
      return [];
    }

    return this.store.getHistory().map((entry) => this.createItem(entry));
  }

  private createItem(entry: HistoryEntry): vscode.TreeItem {
    const { book, progress } = entry;
    // 早期版本可能存了空书名（书名整串被字体混淆时被剥离），这里兜底显示
    const name = book.name?.trim() || `未命名书籍（${book.id.slice(-4)}）`;
    const item = new vscode.TreeItem(name, vscode.TreeItemCollapsibleState.None);

    item.id = book.id;
    const sourceLabel = this.sources.get(book.sourceId)?.label;
    const parts = [
      sourceLabel && sourceLabel !== '番茄小说' ? sourceLabel : '',
      `第 ${progress.chapterIndex}/${progress.chapterTotal} 章`,
      progress.previewOnly ? '试读' : '',
    ].filter((part) => part.length > 0);
    item.description = parts.join(' · ');
    item.contextValue = 'readerBuddy.historyEntry';
    item.iconPath = new vscode.ThemeIcon('book');
    item.tooltip = [name, `${book.author}${book.category ? ` · ${book.category}` : ''}`, `读到：${progress.chapterTitle}`]
      .join('\n');
    item.command = {
      command: 'reader.openHistory',
      title: '继续阅读',
      arguments: [progress.bookId, progress.chapterId],
    };

    return item;
  }

  dispose(): void {
    this.storeSubscription.dispose();
    this.changed.dispose();
  }
}
