const CONTENT_START = 'muye-reader-content';
const CONTENT_END = 'muye-reader-btns';
const FONT_FACE_PATTERN = /@font-face\s*\{[^}]*\}/gi;
const FONT_FAMILY_PATTERN = /font-family\s*:\s*([^;}]+)/i;
const FONT_WEIGHT_PATTERN = /font-weight\s*:\s*(\d+)/i;
const FONT_URL_PATTERN = /url\((['"]?)([^'")]+)\1\)/gi;
/** 番茄对只能试读的章节会在页面上渲染这个提示块。 */
const PREVIEW_MARKER_PATTERN = /SVIP\s*网页畅读|扫码下载[^<]*APP\s*免费读/;

export interface ReaderPageParts {
  /** 正文段落 HTML，字符仍是站点下发的私有区码位。 */
  readonly html: string;
  readonly fontCss: string;
  readonly fontFamily: string;
  readonly fontUrls: readonly string[];
  /** 页面出现 SVIP 试读提示，说明只下发了部分正文。 */
  readonly previewOnly: boolean;
}

/** 从阅读页 HTML 中提取可渲染正文与站点字体声明。 */
export function extractReaderPageParts(pageHtml: string): ReaderPageParts | undefined {
  const html = extractParagraphHtml(pageHtml);
  if (html.length === 0) {
    return undefined;
  }

  const fontFaces = collectFontFaces(pageHtml);
  return {
    html,
    fontCss: fontFaces.map((face) => face.css).join('\n'),
    fontFamily: fontFaces[0]?.family ?? '',
    fontUrls: fontFaces.flatMap((face) => face.urls),
    previewOnly: PREVIEW_MARKER_PATTERN.test(pageHtml),
  };
}

function readContentRegion(pageHtml: string): string {
  const start = pageHtml.indexOf(CONTENT_START);
  if (start < 0) {
    return '';
  }

  const end = pageHtml.indexOf(CONTENT_END, start);
  return end > start ? pageHtml.slice(start, end) : pageHtml.slice(start);
}

interface FontFace {
  readonly css: string;
  readonly family: string;
  readonly urls: readonly string[];
  readonly weight: number;
}

/** 只保留常规字重，避免把 500/700 也塞进 webview。 */
function collectFontFaces(pageHtml: string): FontFace[] {
  const faces: FontFace[] = [];
  const seen = new Set<string>();

  for (const match of pageHtml.matchAll(FONT_FACE_PATTERN)) {
    const css = match[0];
    const weight = Number(FONT_WEIGHT_PATTERN.exec(css)?.[1] ?? '400');
    if (weight !== 400) {
      continue;
    }

    const family = (FONT_FAMILY_PATTERN.exec(css)?.[1] ?? '').trim().replace(/^['"]|['"]$/g, '');
    const urls = [...css.matchAll(FONT_URL_PATTERN)].map((item) => item[2]).filter((url) => url.startsWith('https://'));
    if (family.length === 0 || urls.length === 0 || seen.has(family)) {
      continue;
    }

    seen.add(family);
    faces.push({ css, family, urls, weight });
  }

  return faces;
}

function extractParagraphHtml(pageHtml: string): string {
  const region = readContentRegion(pageHtml);
  if (region.length === 0) {
    return '';
  }

  return [...region.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)]
    .map((match) => `<p>${stripTags(match[1])}</p>`)
    .join('');
}

/** 正文段落只可能有 <br>，其余标签一律剥掉，避免把站点脚本带进 webview。 */
function stripTags(fragment: string): string {
  return fragment
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .trim();
}
