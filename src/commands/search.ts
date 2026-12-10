import * as vscode from 'vscode';
import type { BookSource } from '../sources/types';
import { supportsBrowse, supportsSearch } from '../sources/types';
import { logInfo } from '../logger';
import type { Reader } from '../reader/reader';
import { toAbortSignal, withProgress } from '../ui/progress';
import { extractBookId, pickBook } from './bookPicker';

const BROWSE_ACTION = '浏览书库';
const OPEN_BY_ID_ACTION = '按 ID 打开';

export async function searchNovels(source: BookSource, reader: Reader): Promise<void> {
  if (!supportsSearch(source)) {
    void vscode.window.showInformationMessage(`${source.label} 不支持搜索，请改用其他方式添加书籍。`);
    return;
  }

  const input = await vscode.window.showInputBox({
    title: `搜索 ${source.label}`,
    prompt: '输入书名、作者或关键词（也可以直接粘贴书籍链接 / ID）',
    placeHolder: '例如：十日终焉',
    ignoreFocusOut: true,
    validateInput: (value) => (value.trim().length > 0 ? undefined : '请输入搜索关键词'),
  });
  if (!input) {
    return;
  }

  const keyword = input.trim();
  const directBookId = isBookLinkOrId(keyword) ? extractBookId(keyword) : undefined;
  if (directBookId) {
    const book = await withProgress('正在获取书籍信息…', (token) =>
      source.detail(directBookId, toAbortSignal(token)),
    );
    await reader.openBook(book);
    return;
  }

  const search = source.search!.bind(source);
  const books = await withProgress(`正在搜索「${keyword}」…（首次会借助本机浏览器，请稍候）`, (token) =>
    search(keyword, toAbortSignal(token)),
  );

  if (books.length === 0) {
    await promptFallback(source, keyword);
    return;
  }

  const book = await pickBook(books, `搜索结果（${books.length} 本）`);
  if (!book) {
    return;
  }

  logInfo(`打开书籍：${book.name}（${book.sourceId}/${book.id}）`);
  await reader.openBook(book);
}

function isBookLinkOrId(value: string): boolean {
  return /^\s*\S*fanqienovel\.com\/\S+\s*$/.test(value) || /^\d{15,20}$/.test(value);
}

async function promptFallback(source: BookSource, keyword: string): Promise<void> {
  const viaBrowser = vscode.workspace.getConfiguration('readerBuddy').get<boolean>('searchViaBrowser', true);
  const reason = viaBrowser
    ? '（已尝试借助本机浏览器搜索，仍未拿到结果；可先用「浏览书库」确认网络是否正常）'
    : '（浏览器代跑搜索已被设置关闭）';

  const actions = supportsBrowse(source) ? [BROWSE_ACTION, OPEN_BY_ID_ACTION] : [OPEN_BY_ID_ACTION];
  const choice = await vscode.window.showWarningMessage(
    `没有搜索到与「${keyword}」相关的书籍。${reason}`,
    ...actions,
  );

  if (choice === BROWSE_ACTION) {
    await vscode.commands.executeCommand('reader.browse');
    return;
  }
  if (choice === OPEN_BY_ID_ACTION) {
    await vscode.commands.executeCommand('reader.openById');
  }
}
