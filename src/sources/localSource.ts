import { createHash } from 'node:crypto';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { Book, Chapter, ChapterRender } from '../api/types';
import { NovelError } from '../errors';
import { logInfo } from '../logger';
import type { BookSource, SourceCapabilities } from './types';

export const LOCAL_SOURCE_ID = 'local';
const INDEX_FILE = 'index.json';
const CONTENT_FILE = 'content.txt';
const CACHE_LIMIT = 3;
const PREAMBLE_MIN_CHARS = 50;

interface LocalChapterMeta {
  readonly title: string;
  readonly start: number;
  readonly end: number;
}

interface LocalIndex {
  readonly name: string;
  readonly chapters: readonly LocalChapterMeta[];
}

interface LoadedBook {
  readonly index: LocalIndex;
  readonly content: string;
}

/** 本地 txt 书源：文件按章切好后落盘到 globalStorage，正文直接读本地文件。 */
export class LocalSource implements BookSource {
  readonly id = LOCAL_SOURCE_ID;
  readonly label = '本地文件';
  readonly capabilities: SourceCapabilities = {
    search: false,
    browse: false,
    login: false,
    locked: false,
  };

  private readonly cache = new Map<string, LoadedBook>();

  constructor(private readonly root: vscode.Uri) {}

  /** 导入若干 txt，返回可直接打开的书籍信息。 */
  async importFiles(files: readonly vscode.Uri[]): Promise<Book[]> {
    const imported: Book[] = [];

    for (const file of files) {
      const raw = await vscode.workspace.fs.readFile(file);
      const text = new TextDecoder('utf-8').decode(raw).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
      if (text.trim().length === 0) {
        continue;
      }

      const name = path.basename(file.fsPath, path.extname(file.fsPath));
      const index: LocalIndex = { name, chapters: splitChapters(text) };
      const bookId = buildBookId(file.fsPath);
      const dir = vscode.Uri.joinPath(this.root, bookId);

      await vscode.workspace.fs.createDirectory(dir);
      await writeJson(vscode.Uri.joinPath(dir, INDEX_FILE), index);
      await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(dir, CONTENT_FILE), raw);

      this.cache.delete(bookId);
      logInfo(`导入本地书：${name}（${index.chapters.length} 章）`);
      imported.push(toBook(bookId, index, text.length));
    }

    return imported;
  }

  async detail(bookId: string, _signal?: AbortSignal): Promise<Book> {
    const loaded = await this.load(bookId);
    return toBook(bookId, loaded.index, loaded.content.length);
  }

  async directory(bookId: string, _signal?: AbortSignal): Promise<Chapter[]> {
    const { index } = await this.load(bookId);
    return index.chapters.map((chapter, position) => ({
      id: String(position),
      index: position + 1,
      title: chapter.title,
      locked: false,
    }));
  }

  async render(bookId: string, chapter: Chapter): Promise<ChapterRender> {
    const { index, content } = await this.load(bookId);
    const position = Number(chapter.id);
    const meta = index.chapters[position];
    if (!meta) {
      throw new NovelError('not-found', '本地文件中找不到该章节。');
    }

    return { text: content.slice(meta.start, meta.end).trim() };
  }

  private async load(bookId: string): Promise<LoadedBook> {
    const cached = this.cache.get(bookId);
    if (cached) {
      return cached;
    }

    const dir = vscode.Uri.joinPath(this.root, bookId);
    const [indexRaw, contentRaw] = await Promise.all([
      vscode.workspace.fs.readFile(vscode.Uri.joinPath(dir, INDEX_FILE)),
      vscode.workspace.fs.readFile(vscode.Uri.joinPath(dir, CONTENT_FILE)),
    ]);

    const loaded: LoadedBook = {
      index: JSON.parse(new TextDecoder().decode(indexRaw)) as LocalIndex,
      content: new TextDecoder('utf-8').decode(contentRaw).replace(/\r\n?/g, '\n'),
    };

    this.cache.set(bookId, loaded);
    while (this.cache.size > CACHE_LIMIT) {
      const oldest = this.cache.keys().next();
      if (oldest.done) {
        break;
      }
      this.cache.delete(oldest.value);
    }

    return loaded;
  }
}

/** 标题行：以「第X章」开头、长度有限且不以句读收尾，避免把正文句子误判成章节。 */
const CHAPTER_TITLE_PATTERN =
  /^[ \t　]*(第[0-9零一二三四五六七八九十百千两]{1,8}[章节回](?:[ \t　:：.、·\-]{0,3})[^\n。！？；，、.!?;:]{0,30})$/gm;

/** 按「第X章」标题切章，切不出来就当单章处理。 */
export function splitChapters(text: string): LocalChapterMeta[] {
  const marks: { title: string; start: number }[] = [];
  for (const match of text.matchAll(CHAPTER_TITLE_PATTERN)) {
    if (typeof match.index === 'number') {
      marks.push({ title: match[1].trim(), start: match.index });
    }
  }

  if (marks.length === 0) {
    return [{ title: '全文', start: 0, end: text.length }];
  }

  const chapters: LocalChapterMeta[] = [];
  const preamble = text.slice(0, marks[0].start);
  if (preamble.trim().length >= PREAMBLE_MIN_CHARS) {
    chapters.push({ title: '前言', start: 0, end: marks[0].start });
  }

  marks.forEach((mark, position) => {
    chapters.push({
      title: mark.title,
      start: mark.start,
      end: position + 1 < marks.length ? marks[position + 1].start : text.length,
    });
  });

  return chapters;
}

function toBook(bookId: string, index: LocalIndex, charCount: number): Book {
  return {
    id: bookId,
    sourceId: LOCAL_SOURCE_ID,
    name: index.name,
    author: '本地文件',
    category: `${index.chapters.length} 章`,
    summary: '',
    wordCount: charCount,
  };
}

function buildBookId(fsPath: string): string {
  return `local-${createHash('sha1').update(fsPath).digest('hex').slice(0, 12)}`;
}

async function writeJson(uri: vscode.Uri, value: unknown): Promise<void> {
  await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(JSON.stringify(value)));
}
