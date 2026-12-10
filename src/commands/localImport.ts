import * as vscode from 'vscode';
import type { Reader } from '../reader/reader';
import type { LocalSource } from '../sources/localSource';

/** 导入本地 txt：按「第X章」切章后落盘，导入即打开第一本。 */
export async function importLocalBooks(source: LocalSource, reader: Reader): Promise<void> {
  const picked = await vscode.window.showOpenDialog({
    title: '选择要导入的 txt 文件',
    canSelectFiles: true,
    canSelectFolders: false,
    canSelectMany: true,
    filters: { 文本文件: ['txt', 'md'] },
  });
  if (!picked || picked.length === 0) {
    return;
  }

  const books = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: '正在导入本地书籍…', cancellable: false },
    () => source.importFiles(picked),
  );

  if (books.length === 0) {
    void vscode.window.showWarningMessage('没有导入任何内容，请确认文件是 UTF-8 编码的纯文本。');
    return;
  }

  void vscode.window.showInformationMessage(`已导入 ${books.length} 本书。`);
  await reader.openBook(books[0]);
}
