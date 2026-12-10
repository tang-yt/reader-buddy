import { extractReaderPageParts } from '../content/readerPage';
import { stripPrivateUseChars } from '../content/sanitize';
import { NovelError, isCancellation } from '../errors';
import { getJsonOrUndefined, getText } from './http';
import type { Book, BrowseQuery, Chapter, ChapterRender } from './types';

const SOURCE_ID = 'fanqie';
const SITE_ORIGIN = 'https://fanqienovel.com';

const ENDPOINTS = {
  search: `${SITE_ORIGIN}/api/author/search/search_book/v1`,
  library: `${SITE_ORIGIN}/api/author/library/book_list/v0/`,
  directory: `${SITE_ORIGIN}/api/reader/directory/detail`,
} as const;

const SEARCH_PAGE_SIZE = 10;
const LIBRARY_PAGE_SIZE = 20;

const GENDER_PARAMS = { male: '1', female: '0' } as const;

const BOOK_ID_KEYS = ['book_id', 'bookId', 'id'];
const BOOK_NAME_KEYS = ['book_name', 'bookName', 'name', 'title'];
const BOOK_AUTHOR_KEYS = ['author', 'author_name', 'authorName'];
const BOOK_SUMMARY_KEYS = ['abstract', 'book_abstract', 'description', 'desc', 'intro'];
const BOOK_CATEGORY_KEYS = ['category', 'category_name', 'categoryName', 'tags'];
const BOOK_WORD_COUNT_KEYS = ['word_count', 'word_number', 'wordCount'];
const BOOK_SCORE_KEYS = ['score', 'rank_score'];

const CHAPTER_ID_KEYS = ['itemId', 'item_id', 'chapter_id', 'chapterId', 'id'];
const CHAPTER_TITLE_KEYS = ['title', 'chapter_name', 'chapterName', 'name'];
const CHAPTER_INDEX_KEYS = ['realChapterOrder', 'chapter_index', 'chapterIndex', 'index', 'order'];
const CHAPTER_LOCKED_KEYS = ['needPay', 'isChapterLock', 'isPaidPublication'];

const SEARCH_LIST_KEYS = ['search_book_data_list', 'search_book_list', 'book_list', 'books', 'list'];
const LIBRARY_LIST_KEYS = ['book_list', 'books', 'list'];

export interface ClientSettings {
  readonly timeoutMs: number;
  readonly retries: number;
  readonly minRequestIntervalMs: number;
  readonly userAgent: string;
}

export interface FanqieClientDeps {
  readonly settings: () => ClientSettings;
  readonly cookie: () => Promise<string | undefined>;
  /** 直连接口拿不到结果时，用受控浏览器代跑签名搜索并回传原始 JSON。 */
  readonly browserSearch?: (keyword: string, signal?: AbortSignal) => Promise<unknown | undefined>;
}

interface RawChapter {
  readonly id: string;
  readonly title?: string;
  readonly index?: number;
  readonly locked: boolean;
}

/** 直连 fanqienovel.com 网页端接口。 */
export class FanqieClient {
  private nextRequestAt = 0;

  constructor(private readonly deps: FanqieClientDeps) {}

  async searchBooks(keyword: string, pageIndex = 0, signal?: AbortSignal): Promise<Book[]> {
    const trimmed = keyword.trim();
    if (trimmed.length === 0) {
      return [];
    }

    const direct = await this.tryDirectSearch(trimmed, pageIndex, signal);
    if (direct.length > 0) {
      return direct;
    }

    // 搜索接口要求站点 JS 生成的 a_bogus 签名，直连必然为空，退化到受控浏览器
    if (pageIndex > 0 || !this.deps.browserSearch) {
      return [];
    }

    const payload = await this.deps.browserSearch(trimmed, signal);
    if (payload === undefined) {
      return [];
    }
    return toBooks(payload);
  }

  private async tryDirectSearch(keyword: string, pageIndex: number, signal?: AbortSignal): Promise<Book[]> {
    try {
      const data = await this.requestJson(
        ENDPOINTS.search,
        {
          filter: '127,127,127,127',
          page_count: String(SEARCH_PAGE_SIZE),
          page_index: String(pageIndex),
          query_type: '0',
          query_word: keyword,
        },
        undefined,
        signal,
      );

      return data === undefined ? [] : toBooks(data);
    } catch (error) {
      if (isCancellation(error)) {
        throw error;
      }
      return [];
    }
  }

  async browseBooks(query: BrowseQuery, signal?: AbortSignal): Promise<Book[]> {
    const data = await this.requestJson(
      ENDPOINTS.library,
      {
        page_count: String(query.pageSize || LIBRARY_PAGE_SIZE),
        page_index: String(query.pageIndex),
        gender: GENDER_PARAMS[query.gender],
        category_id: '-1',
        creation_status: '-1',
        word_count: '-1',
        book_type: '-1',
        sort: '0',
      },
      undefined,
      signal,
    );

    if (data === undefined) {
      return [];
    }

    return toBooks(data, LIBRARY_LIST_KEYS);
  }

  async getBookDetail(bookId: string, signal?: AbortSignal): Promise<Book> {
    const html = await this.requestText(`${SITE_ORIGIN}/page/${bookId}`, bookId, signal);
    const title = matchFirst(html, /<title>([\s\S]*?)<\/title>/i) ?? '';
    const summary = matchFirst(html, /<meta\s+name="description"\s+content="([\s\S]*?)"/i) ?? '';

    return {
      id: bookId,
      sourceId: SOURCE_ID,
      name: normalizeBookName(title) || `书籍 ${bookId}`,
      author: '未知作者',
      category: '',
      summary: decodeHtml(summary).trim(),
      wordCount: 0,
    };
  }

  async getChapters(bookId: string, signal?: AbortSignal): Promise<Chapter[]> {
    const payload = await this.requestJson(ENDPOINTS.directory, { bookId }, bookId, signal);
    const data = unwrapData(payload);
    const raws = collectRawChapters(data).map(toChapter).filter((chapter): chapter is RawChapter => chapter !== undefined);

    if (raws.length === 0) {
      throw new NovelError('not-found', '没有获取到章节列表，可能该书已下架或接口发生变更。');
    }

    return finalizeChapters(raws);
  }

  /** 网页渲染模式：取阅读页正文 HTML 与站点字体声明。 */
  async getChapterRender(
    bookId: string,
    chapter: Chapter,
    signal?: AbortSignal,
  ): Promise<ChapterRender | undefined> {
    const html = await this.requestText(`${SITE_ORIGIN}/reader/${chapter.id}`, bookId, signal);
    const parts = extractReaderPageParts(html);
    if (!parts) {
      return undefined;
    }

    return {
      html: parts.html,
      font: { family: parts.fontFamily, urls: parts.fontUrls },
      previewOnly: parts.previewOnly,
    };
  }

  // ---------- 内部实现 ----------

  private async requestJson(
    url: string,
    params: Record<string, string>,
    bookId: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<unknown | undefined> {
    const endpoint = this.buildUrl(url, params);
    const payload = await getJsonOrUndefined(endpoint, await this.requestOptions(bookId, signal));
    return payload;
  }

  private async requestText(
    url: string,
    bookId: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<string> {
    const endpoint = this.buildUrl(url, {});
    return getText(endpoint, await this.requestOptions(bookId, signal));
  }

  private buildUrl(url: string, params: Record<string, string>): string {
    const endpoint = new URL(url);
    for (const [key, value] of Object.entries(params)) {
      endpoint.searchParams.set(key, value);
    }
    return endpoint.toString();
  }

  private async requestOptions(
    bookId: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<{ timeoutMs: number; retries: number; headers: Record<string, string>; signal?: AbortSignal }> {
    await this.throttle();

    const settings = this.deps.settings();
    const headers: Record<string, string> = {
      'User-Agent': settings.userAgent,
      Referer: bookId ? `${SITE_ORIGIN}/page/${bookId}` : `${SITE_ORIGIN}/`,
    };

    const cookie = await this.deps.cookie();
    if (cookie) {
      headers.Cookie = cookie;
    }

    return { timeoutMs: settings.timeoutMs, retries: settings.retries, headers, signal };
  }

  /** 串行化请求节奏，避免触发频控。 */
  private async throttle(): Promise<void> {
    const interval = Math.max(0, this.deps.settings().minRequestIntervalMs);
    const now = Date.now();
    const wait = Math.max(0, this.nextRequestAt - now);
    this.nextRequestAt = now + wait + interval;

    if (wait > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, wait));
    }
  }
}

// ---------- 响应解包与字段映射 ----------

/** 校验外层 {code,message,data} 信封并取出 data。 */
function unwrapData(payload: unknown): unknown {
  if (!isRecord(payload)) {
    throw new NovelError('parse', '接口返回结构异常，可能被风控拦截或接口已调整。');
  }

  const code = toOptionalNumber(payload.status_code ?? payload.code);
  const isSuccess = code === undefined || code === 0 || code === 200;
  if (!isSuccess) {
    const message = readMessage(payload) ?? `接口返回错误码 ${String(code)}`;
    if (code === 401 || code === 403) {
      throw new NovelError('auth', `番茄小说鉴权失败：${message}，请更新登录 Cookie。`);
    }
    throw new NovelError('api', `番茄小说接口返回错误：${message}`);
  }

  return payload.data;
}

function toBooks(payload: unknown, listKeys: readonly string[] = SEARCH_LIST_KEYS): Book[] {
  return unwrapList(payload, listKeys)
    .map(toBook)
    .filter((book): book is Book => book !== undefined);
}

function unwrapList(payload: unknown, listKeys: readonly string[]): unknown[] {
  const data = unwrapData(payload);
  if (Array.isArray(data)) {
    return data;
  }
  if (!isRecord(data)) {
    return [];
  }

  for (const key of listKeys) {
    const value = data[key];
    if (Array.isArray(value)) {
      return value;
    }
  }
  return [];
}

function collectRawChapters(data: unknown): unknown[] {
  if (!isRecord(data)) {
    return [];
  }

  for (const key of ['chapter_list', 'chapterList', 'item_list', 'items']) {
    const value = data[key];
    if (Array.isArray(value) && value.length > 0) {
      return value;
    }
  }

  const volumes = data.chapterListWithVolume;
  if (Array.isArray(volumes)) {
    const flattened: unknown[] = [];
    for (const volume of volumes) {
      if (Array.isArray(volume)) {
        flattened.push(...volume);
      } else if (isRecord(volume)) {
        for (const key of ['chapterList', 'chapter_list', 'items']) {
          const value = volume[key];
          if (Array.isArray(value)) {
            flattened.push(...value);
          }
        }
      }
    }
    if (flattened.length > 0) {
      return flattened;
    }
  }

  const itemIds = data.allItemIds;
  if (Array.isArray(itemIds)) {
    return itemIds.map((id) => ({ itemId: id }));
  }

  return [];
}

function toChapter(raw: unknown): RawChapter | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }

  const id = pickString(raw, CHAPTER_ID_KEYS);
  if (!id) {
    return undefined;
  }

  return {
    id,
    title: pickString(raw, CHAPTER_TITLE_KEYS),
    index: pickNumber(raw, CHAPTER_INDEX_KEYS),
    locked: CHAPTER_LOCKED_KEYS.some((key) => isTruthyFlag(raw[key])),
  };
}

/** 统一序号：优先使用接口给的章节序号排序，再压平成从 1 开始的连续序号。 */
function finalizeChapters(raws: readonly RawChapter[]): Chapter[] {
  const hasFullIndex = raws.every((chapter) => chapter.index !== undefined);
  const ordered = hasFullIndex
    ? [...raws].sort((left, right) => (left.index ?? 0) - (right.index ?? 0))
    : [...raws];

  return ordered.map((chapter, position) => ({
    id: chapter.id,
    index: position + 1,
    title: stripPrivateUseChars(chapter.title ?? `第${position + 1}章`),
    locked: chapter.locked,
  }));
}

function toBook(raw: unknown): Book | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }

  const id = pickString(raw, BOOK_ID_KEYS);
  const name = pickString(raw, BOOK_NAME_KEYS);
  if (!id || !name) {
    return undefined;
  }

  return {
    id,
    sourceId: SOURCE_ID,
    name: normalizeName(stripPrivateUseChars(name), id),
    author: stripPrivateUseChars(pickString(raw, BOOK_AUTHOR_KEYS) ?? '未知作者').trim() || '未知作者',
    category: pickString(raw, BOOK_CATEGORY_KEYS) ?? '',
    summary: stripPrivateUseChars((pickString(raw, BOOK_SUMMARY_KEYS) ?? '').trim()),
    wordCount: pickNumber(raw, BOOK_WORD_COUNT_KEYS) ?? 0,
    score: pickNumber(raw, BOOK_SCORE_KEYS),
  };
}

/** 书名可能整串被字体混淆，剥离后为空时给出可区分的兜底名。 */
function normalizeName(name: string, bookId: string): string {
  const trimmed = name.trim();
  return trimmed.length > 0 ? trimmed : `未命名书籍（${bookId.slice(-4)}）`;
}

// ---------- 通用小工具 ----------

function matchFirst(source: string, pattern: RegExp): string | undefined {
  const match = pattern.exec(source);
  return match ? match[1] : undefined;
}

function decodeHtml(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function normalizeBookName(title: string): string {
  const head = title.split('_')[0] ?? '';
  return head
    .replace(/完整版在线免费阅读|在线免费阅读|全文免费阅读|最新章节|无弹窗|免费阅读|完整版/g, '')
    .replace(/小说$/, '')
    .trim();
}

function isTruthyFlag(value: unknown): boolean {
  if (value === true) {
    return true;
  }
  if (typeof value === 'number') {
    return value !== 0;
  }
  if (typeof value === 'string') {
    return value === '1' || value === 'true';
  }
  return false;
}

function readMessage(payload: Record<string, unknown>): string | undefined {
  for (const key of ['message', 'msg', 'err_msg', 'error']) {
    const value = payload[key];
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
  }
  return undefined;
}

function pickString(source: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = toOptionalString(source[key]);
    if (value !== undefined) {
      return value;
    }
  }
  return undefined;
}

function pickNumber(source: Record<string, unknown>, keys: readonly string[]): number | undefined {
  for (const key of keys) {
    const value = toOptionalNumber(source[key]);
    if (value !== undefined) {
      return value;
    }
  }
  return undefined;
}

function toOptionalString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}

function toOptionalNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
