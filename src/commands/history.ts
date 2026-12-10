import * as vscode from 'vscode';
import type { LibraryStore } from '../reader/store';

/**
 * 从阅读历史中移除一本书（连带阅读进度）。
 * 视图内联按钮传的是 TreeItem 对象，命令面板调用时可能传书籍 ID，两种都要兼容。
 */
export async function removeHistoryEntry(
  store: LibraryStore,
  target: string | vscode.TreeItem | undefined,
): Promise<void> {
  const bookId = resolveBookId(target);
  if (!bookId) {
    void vscode.window.showWarningMessage('没有识别到要移除的书籍，请刷新历史列表后重试。');
    return;
  }

  const book = store.getBook(bookId);
  const name = book?.name?.trim() || `书籍 ${bookId.slice(-4)}`;
  const confirmed = await vscode.window.showWarningMessage(
    `确定要从阅读历史中移除《${name}》吗？阅读进度会一并删除。`,
    { modal: true },
    '移除',
  );
  if (confirmed !== '移除') {
    return;
  }

  await store.removeBook(bookId);
}

function resolveBookId(target: string | vscode.TreeItem | undefined): string | undefined {
  if (typeof target === 'string') {
    return target.trim().length > 0 ? target : undefined;
  }
  if (target && typeof target === 'object' && typeof target.id === 'string' && target.id.length > 0) {
    return target.id;
  }
  return undefined;
}
