export interface Book {
  readonly id: string;
  /** 书源标识，决定后续目录/正文由哪个源提供。 */
  readonly sourceId: string;
  readonly name: string;
  readonly author: string;
  readonly category: string;
  readonly summary: string;
  /** 总字数，0 表示接口未返回。 */
  readonly wordCount: number;
  /** 评分，undefined 表示接口未返回。 */
  readonly score?: number;
}

export interface Chapter {
  readonly id: string;
  /** 章节序号，从 1 开始。 */
  readonly index: number;
  readonly title: string;
  /** 付费或锁定章节。 */
  readonly locked: boolean;
}

/** 站点字体：正文含私有区字符时必须用它才能显示真实文字。 */
export interface ChapterFont {
  readonly family: string;
  readonly urls: readonly string[];
}

/**
 * 章节正文。两种形态二选一：
 * - html：已经是段落 HTML（站点原样结构）；
 * - text：纯文本，由渲染层按行包成段落。
 */
export interface ChapterRender {
  readonly html?: string;
  readonly text?: string;
  readonly font?: ChapterFont;
  /** 数据源只下发了试读片段。 */
  readonly previewOnly?: boolean;
}

export type BookGender = 'male' | 'female';

export interface BrowseQuery {
  readonly gender: BookGender;
  readonly pageIndex: number;
  readonly pageSize: number;
}
