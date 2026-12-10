import * as vscode from 'vscode';
import type { Book } from '../api/types';

const TEN_THOUSAND = 10000;

interface BookPickItem extends vscode.QuickPickItem {
  readonly book: Book;
}

export async function pickBook(books: readonly Book[], title: string): Promise<Book | undefined> {
  if (books.length === 0) {
    return undefined;
  }

  const picked = await vscode.window.showQuickPick<BookPickItem>(books.map(toBookPickItem), {
    title,
    placeHolder: '选择一本书开始阅读',
    matchOnDescription: true,
    matchOnDetail: true,
  });

  return picked?.book;
}

function toBookPickItem(book: Book): BookPickItem {
  const wordCount = book.wordCount > 0 ? `${(book.wordCount / TEN_THOUSAND).toFixed(1)} 万字` : '';
  const score = book.score !== undefined ? `评分 ${book.score}` : '';

  return {
    label: book.name,
    description: book.author,
    detail: [book.category, wordCount, score].filter((part) => part.length > 0).join(' · '),
    book,
  };
}

/** 从链接或纯文本中解析书籍 ID。 */
export function extractBookId(input: string): string | undefined {
  const match = /(\d{15,20})/.exec(input.trim());
  return match ? match[1] : undefined;
}
