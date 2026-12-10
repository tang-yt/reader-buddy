import * as vscode from 'vscode';
import type { BookGender } from '../api/types';
import type { BookSource } from '../sources/types';
import { supportsBrowse } from '../sources/types';
import { logInfo } from '../logger';
import type { Reader } from '../reader/reader';
import { toAbortSignal, withProgress } from '../ui/progress';
import { extractBookId, pickBook } from './bookPicker';

const BROWSE_PAGE_SIZE = 20;

interface GenderPickItem extends vscode.QuickPickItem {
  readonly gender: BookGender;
}

const GENDER_ITEMS: readonly GenderPickItem[] = [
  { label: '男频', description: '男生频道', gender: 'male' },
  { label: '女频', description: '女生频道', gender: 'female' },
];

/** 浏览书库：按频道拉取书目，适合“不知道看什么”的场景。 */
export async function browseLibrary(source: BookSource, reader: Reader): Promise<void> {
  if (!supportsBrowse(source)) {
    void vscode.window.showInformationMessage(`${source.label} 不提供书库浏览。`);
    return;
  }

  const genderPick = await vscode.window.showQuickPick<GenderPickItem>([...GENDER_ITEMS], {
    title: `浏览 ${source.label} 书库`,
    placeHolder: '选择频道',
  });
  if (!genderPick) {
    return;
  }

  const browse = source.browse!.bind(source);
  const books = await withProgress(`正在加载${genderPick.label}书目…`, (token) =>
    browse({ gender: genderPick.gender, pageIndex: 0, pageSize: BROWSE_PAGE_SIZE }, toAbortSignal(token)),
  );

  const book = await pickBook(books, `${genderPick.label}书目（${books.length} 本）`);
  if (!book) {
    return;
  }

  logInfo(`从书库打开：${book.name}（${book.sourceId}/${book.id}）`);
  await reader.openBook(book);
}

/** 通过书籍 ID 或详情页链接直接打开一本书。 */
export async function openBookFromInput(source: BookSource, reader: Reader): Promise<void> {
  const input = await vscode.window.showInputBox({
    title: '按链接或 ID 打开',
    prompt: '粘贴番茄小说详情页链接，或直接输入书籍 ID',
    placeHolder: 'https://fanqienovel.com/page/7143038691944959011',
    ignoreFocusOut: true,
    validateInput: (value) => (extractBookId(value) ? undefined : '没有识别出书籍 ID（应为 15~20 位数字）'),
  });
  if (!input) {
    return;
  }

  const bookId = extractBookId(input);
  if (!bookId) {
    return;
  }

  const book = await withProgress('正在获取书籍信息…', (token) =>
    source.detail(bookId, toAbortSignal(token)),
  );

  logInfo(`按 ID 打开书籍：${book.name}（${book.id}）`);
  await reader.openBook(book);
}
