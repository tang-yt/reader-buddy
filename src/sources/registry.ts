import { NovelError } from '../errors';
import type { BookSource } from './types';

/** 书源注册表：按 id 查找，第一个注册的作为默认源。 */
export class SourceRegistry {
  private readonly sources = new Map<string, BookSource>();

  constructor(private readonly fallbackId: string) {}

  register(source: BookSource): this {
    this.sources.set(source.id, source);
    return this;
  }

  get(sourceId: string): BookSource | undefined {
    return this.sources.get(sourceId);
  }

  /** 取书源，找不到时回退到默认源，避免历史数据里的旧 id 直接失效。 */
  resolve(sourceId: string | undefined): BookSource {
    const source = sourceId ? this.sources.get(sourceId) : undefined;
    if (source) {
      return source;
    }

    const fallback = this.sources.get(this.fallbackId);
    if (!fallback) {
      throw new NovelError('not-found', `书源 ${sourceId ?? this.fallbackId} 未注册。`);
    }
    return fallback;
  }

  list(): BookSource[] {
    return [...this.sources.values()];
  }
}
