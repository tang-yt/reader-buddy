import type { Book, BrowseQuery, Chapter, ChapterRender } from '../api/types';

/** 书源能力声明，UI 按它决定显示哪些入口。 */
export interface SourceCapabilities {
  readonly search: boolean;
  readonly browse: boolean;
  readonly login: boolean;
  /** 存在付费/锁定章节。 */
  readonly locked: boolean;
}

/**
 * 一个可插拔的书源。新增站点只需实现本接口并注册到 SourceRegistry，
 * 阅读、历史、目录、进度等上层逻辑无需改动。
 */
export interface BookSource {
  readonly id: string;
  readonly label: string;
  readonly capabilities: SourceCapabilities;

  search?(keyword: string, signal?: AbortSignal): Promise<Book[]>;
  browse?(query: BrowseQuery, signal?: AbortSignal): Promise<Book[]>;
  detail(bookId: string, signal?: AbortSignal): Promise<Book>;
  directory(bookId: string, signal?: AbortSignal): Promise<Chapter[]>;
  render(bookId: string, chapter: Chapter, signal?: AbortSignal): Promise<ChapterRender>;
}

export function supportsBrowse(source: BookSource): boolean {
  return source.capabilities.browse && typeof source.browse === 'function';
}

export function supportsSearch(source: BookSource): boolean {
  return source.capabilities.search && typeof source.search === 'function';
}
