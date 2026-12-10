import type { FanqieClient } from '../api/fanqieClient';
import type { Book, BrowseQuery, Chapter, ChapterRender } from '../api/types';
import { NovelError } from '../errors';
import type { BookSource, SourceCapabilities } from './types';

export const FANQIE_SOURCE_ID = 'fanqie';

/** 番茄小说书源：把网页端客户端适配成通用 BookSource。 */
export class FanqieSource implements BookSource {
  readonly id = FANQIE_SOURCE_ID;
  readonly label = '番茄小说';
  readonly capabilities: SourceCapabilities = {
    search: true,
    browse: true,
    login: true,
    locked: true,
  };

  constructor(private readonly client: FanqieClient) {}

  search(keyword: string, signal?: AbortSignal): Promise<Book[]> {
    return this.client.searchBooks(keyword, 0, signal);
  }

  browse(query: BrowseQuery, signal?: AbortSignal): Promise<Book[]> {
    return this.client.browseBooks(query, signal);
  }

  detail(bookId: string, signal?: AbortSignal): Promise<Book> {
    return this.client.getBookDetail(bookId, signal);
  }

  directory(bookId: string, signal?: AbortSignal): Promise<Chapter[]> {
    return this.client.getChapters(bookId, signal);
  }

  async render(bookId: string, chapter: Chapter, signal?: AbortSignal): Promise<ChapterRender> {
    const render = await this.client.getChapterRender(bookId, chapter, signal);
    if (!render) {
      throw new NovelError('not-found', '没能从阅读页解析出正文，请稍后重试。');
    }
    return render;
  }
}
