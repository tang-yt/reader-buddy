import * as vscode from 'vscode';
import type { LibraryStore } from '../reader/store';

const MAX_BOOK_NAME_LENGTH = 10;

/** 状态栏：显示当前读到哪一章，点击打开目录。 */
export class ReaderStatusBar implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem;

  constructor(private readonly store: LibraryStore) {
    this.item = vscode.window.createStatusBarItem('fanqie.progress', vscode.StatusBarAlignment.Right, 100);
    this.item.name = '番茄小说进度';
    this.item.command = 'reader.openCatalog';
  }

  refresh(): void {
    const latest = this.store.getLatestProgress();
    if (!latest) {
      this.item.hide();
      return;
    }

    const bookName = this.store.getBook(latest.bookId)?.name ?? '阅读中';
    this.item.text = `$(book) ${truncate(bookName)} ${latest.chapterIndex}/${latest.chapterTotal}`;
    this.item.tooltip = `${bookName}\n读到：${latest.chapterTitle}\n点击打开目录`;
    this.item.show();
  }

  dispose(): void {
    this.item.dispose();
  }
}

function truncate(name: string): string {
  return name.length > MAX_BOOK_NAME_LENGTH ? `${name.slice(0, MAX_BOOK_NAME_LENGTH)}…` : name;
}
