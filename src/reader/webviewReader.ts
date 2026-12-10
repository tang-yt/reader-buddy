import * as crypto from 'node:crypto';
import * as vscode from 'vscode';
import { getBuffer } from '../api/http';
import type { Book, Chapter, ChapterFont, ChapterRender } from '../api/types';
import { describeError } from '../errors';
import { logInfo, logWarn } from '../logger';
import type { ChapterRenderer } from './reader';

const PANEL_VIEW_TYPE = 'reader.chapterReader';
const FONT_FAMILY_ALIAS = 'ReaderBuddyWebFont';
const FONT_DOWNLOAD_TIMEOUT_MS = 15000;

export interface WebviewReaderDeps {
  /** 字体缓存目录（globalStorage 下）。 */
  readonly fontsDir: vscode.Uri;
}

interface CurrentChapter {
  readonly book?: Book;
  readonly chapter: Chapter;
  readonly chapters: readonly Chapter[];
  readonly render: ChapterRender;
}

/**
 * 阅读面板：把书源给的正文渲染出来。
 * 含私有区字符的站点（番茄）需要站点字体，纯文本源直接按段落渲染。
 */
export class WebviewReader implements ChapterRenderer, vscode.Disposable {
  private panel?: vscode.WebviewPanel;
  private current?: CurrentChapter;
  private readonly fonts = new Map<string, vscode.Uri>();
  private renderSeq = 0;

  constructor(private readonly deps: WebviewReaderDeps) {}

  async show(
    book: Book | undefined,
    chapter: Chapter,
    chapters: readonly Chapter[],
    render: ChapterRender,
    _token?: vscode.CancellationToken,
  ): Promise<void> {
    const panel = this.ensurePanel();
    const seq = ++this.renderSeq;
    this.current = { book, chapter, chapters, render };

    panel.title = chapter.title;
    const fontUri = await this.ensureFont(render.font);
    if (seq !== this.renderSeq) {
      return;
    }

    panel.webview.html = renderChapterHtml(panel.webview, {
      book,
      chapter,
      chapters,
      render,
      fontUri,
      previewOnly: chapter.locked || render.previewOnly === true,
      readerUrl: readerUrlFor(book, chapter),
    });
    panel.reveal(undefined, true);
  }

  showMessage(message: string): void {
    const panel = this.ensurePanel();
    this.renderSeq += 1;
    panel.webview.html = renderNoticeHtml(panel.webview, message);
  }

  /** 按当前章节重新渲染（源数据不会重取，重载走 Reader.openChapter）。 */
  async refresh(): Promise<void> {
    const current = this.current;
    if (!current) {
      return;
    }
    await this.show(current.book, current.chapter, current.chapters, current.render);
  }

  dispose(): void {
    this.panel?.dispose();
    this.panel = undefined;
  }

  private ensurePanel(): vscode.WebviewPanel {
    if (this.panel) {
      return this.panel;
    }

    const panel = vscode.window.createWebviewPanel(PANEL_VIEW_TYPE, 'ReaderBuddy', vscode.ViewColumn.One, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [this.deps.fontsDir],
    });

    panel.onDidDispose(() => {
      this.panel = undefined;
      this.current = undefined;
    });

    panel.webview.onDidReceiveMessage((message: unknown) => {
      void this.handleMessage(message);
    });

    this.panel = panel;
    return panel;
  }

  private async handleMessage(message: unknown): Promise<void> {
    const payload = typeof message === 'object' && message !== null ? (message as Record<string, unknown>) : {};

    if (payload.type === 'openExternal') {
      await this.openExternal(payload.url);
      return;
    }
    if (payload.type === 'next') {
      await vscode.commands.executeCommand('reader.nextChapter');
      return;
    }
    if (payload.type === 'prev') {
      await vscode.commands.executeCommand('reader.prevChapter');
      return;
    }
    if (payload.type === 'catalog') {
      await vscode.commands.executeCommand('reader.openCatalog');
      return;
    }
    if (payload.type === 'reload') {
      await vscode.commands.executeCommand('reader.reloadChapter');
    }
  }

  /** 只允许打开番茄域名，避免 webview 消息被滥用来拉起任意链接。 */
  private async openExternal(target: unknown): Promise<void> {
    if (typeof target !== 'string') {
      return;
    }

    let url: URL;
    try {
      url = new URL(target);
    } catch {
      return;
    }

    if (url.protocol !== 'https:' || !url.hostname.endsWith('fanqienovel.com')) {
      return;
    }

    await vscode.env.openExternal(vscode.Uri.parse(url.toString()));
  }

  /** 站点字体下载到本地并以 webview 资源方式引用，规避跨域并做长期缓存。 */
  private async ensureFont(font: ChapterFont | undefined): Promise<vscode.Uri | undefined> {
    const source = font?.urls.find((url) => url.includes('.woff2')) ?? font?.urls[0];
    if (!source) {
      return undefined;
    }

    const cached = this.fonts.get(source);
    if (cached) {
      return cached;
    }

    const fileName = `${hash(source)}.woff2`;
    const target = vscode.Uri.joinPath(this.deps.fontsDir, fileName);

    if (!(await pathExists(target))) {
      try {
        const buffer = await getBuffer(source, {
          timeoutMs: FONT_DOWNLOAD_TIMEOUT_MS,
          retries: 1,
          headers: { Accept: '*/*' },
        });
        await vscode.workspace.fs.createDirectory(this.deps.fontsDir);
        await vscode.workspace.fs.writeFile(target, buffer);
        logInfo(`已缓存正文字体：${fileName}（${buffer.byteLength} 字节）`);
      } catch (error) {
        logWarn(`正文字体下载失败：${describeError(error)}`);
        return undefined;
      }
    }

    this.fonts.set(source, target);
    return target;
  }
}

interface ChapterHtmlOptions {
  readonly book?: Book;
  readonly chapter: Chapter;
  readonly chapters: readonly Chapter[];
  readonly render: ChapterRender;
  readonly fontUri?: vscode.Uri;
  readonly previewOnly: boolean;
  readonly readerUrl?: string;
}

function renderChapterHtml(webview: vscode.Webview, options: ChapterHtmlOptions): string {
  const { book, chapter, chapters, render, fontUri, previewOnly, readerUrl } = options;
  const position = chapters.findIndex((item) => item.id === chapter.id);
  const hasPrev = position > 0;
  const hasNext = position >= 0 && position < chapters.length - 1;

  const meta = [book ? `《${book.name}》${book.author ? `· ${book.author}` : ''}` : '', `${chapter.title}`]
    .filter((part) => part.length > 0)
    .join('\n');
  const progress = [
    position >= 0 ? `第 ${position + 1} / ${chapters.length} 章` : '',
    previewOnly ? '试读片段' : '',
    render.font && !fontUri ? '正文字体加载失败，正文可能显示为方块' : '',
  ]
    .filter((part) => part.length > 0)
    .join('　·　');

  const bodyHtml = render.html ?? textToHtml(render.text ?? '');
  const renderedChars = bodyHtml.replace(/<[^>]*>/g, '').length;
  const previewBanner =
    previewOnly && readerUrl
      ? `<div class="preview">
  <span>本章为试读片段：数据源只下发了前 ${renderedChars} 字，完整内容需在对应客户端内阅读。</span>
  <button id="openBrowser">在浏览器打开本章</button>
</div>`
      : '';

  const fontFace = fontUri
    ? `@font-face{font-family:'${FONT_FAMILY_ALIAS}';src:url('${webview.asWebviewUri(fontUri)}') format('woff2');font-weight:400;font-display:block;}`
    : '';
  const fontFamily = fontUri
    ? `'${FONT_FAMILY_ALIAS}', ${render.font?.family ?? 'serif'}`
    : (render.font?.family ?? 'inherit');

  const nonce = createNonce();
  const csp = [
    "default-src 'none'",
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `font-src ${webview.cspSource}`,
    `img-src ${webview.cspSource} data:`,
    `script-src 'nonce-${nonce}'`,
  ].join('; ');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>
${fontFace}
  :root { color-scheme: light dark; }
  html, body { margin: 0; padding: 0; }
  body {
    background: var(--vscode-editor-background);
    color: var(--vscode-editor-foreground);
    font-family: var(--vscode-editor-font-family, -apple-system), 'PingFang SC', 'Microsoft YaHei', sans-serif;
    font-size: calc(var(--vscode-editor-font-size, 14px) * 1.15);
    line-height: 1.95;
    -webkit-font-smoothing: antialiased;
  }
  .page { max-width: 42em; margin: 0 auto; padding: 28px 34px 104px; }
  .meta { font-size: 0.78em; opacity: 0.62; white-space: pre-wrap; margin-bottom: 6px; }
  .progress { font-size: 0.72em; opacity: 0.45; margin-bottom: 22px; }
  .preview {
    display: flex; gap: 12px; align-items: center; justify-content: space-between;
    margin: 0 0 20px; padding: 10px 14px;
    border-left: 3px solid var(--vscode-editorWarning-foreground, #d18616);
    background: var(--vscode-inputValidation-warningBackground, rgba(209,134,22,0.12));
    font-size: 0.8em; line-height: 1.6;
  }
  .preview button { flex: none; }
  .content { font-family: ${fontFamily}; }
  .content p { margin: 0 0 0.85em; text-indent: 2em; }
  .nav {
    position: fixed; left: 0; right: 0; bottom: 0;
    display: flex; gap: 8px; justify-content: center; align-items: center;
    padding: 10px 16px;
    background: var(--vscode-editorWidget-background, var(--vscode-editor-background));
    border-top: 1px solid var(--vscode-editorWidget-border, rgba(128,128,128,0.35));
  }
  button {
    background: var(--vscode-button-secondaryBackground);
    color: var(--vscode-button-secondaryForeground);
    border: none; border-radius: 3px; padding: 6px 16px;
    font-size: 12px; cursor: pointer;
  }
  button:hover:not(:disabled) { background: var(--vscode-button-secondaryHoverBackground); }
  button:disabled { opacity: 0.4; cursor: default; }
</style>
</head>
<body>
<div class="page">
  <div class="meta">${escapeHtml(meta)}</div>
  <div class="progress">${escapeHtml(progress)}</div>
  ${previewBanner}
  <div class="content">${bodyHtml}</div>
</div>
<div class="nav">
  <button id="prev" ${hasPrev ? '' : 'disabled'}>上一章</button>
  <button id="catalog">目录</button>
  <button id="reload">重新加载</button>
  <button id="next" ${hasNext ? '' : 'disabled'}>下一章</button>
</div>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const send = (type) => vscode.postMessage({ type });
  document.getElementById('prev').addEventListener('click', () => send('prev'));
  document.getElementById('catalog').addEventListener('click', () => send('catalog'));
  document.getElementById('reload').addEventListener('click', () => send('reload'));
  document.getElementById('next').addEventListener('click', () => send('next'));
  const openBrowser = document.getElementById('openBrowser');
  if (openBrowser) {
    openBrowser.addEventListener('click', () => vscode.postMessage({ type: 'openExternal', url: ${JSON.stringify(
      readerUrl ?? '',
    )} }));
  }
  window.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowRight') send('next');
    if (event.key === 'ArrowLeft') send('prev');
  });
</script>
</body>
</html>`;
}

function renderNoticeHtml(webview: vscode.Webview, message: string): string {
  const nonce = createNonce();
  const csp = ["default-src 'none'", `style-src ${webview.cspSource} 'unsafe-inline'`, `script-src 'nonce-${nonce}'`].join(
    '; ',
  );

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<style>
  body {
    background: var(--vscode-editor-background);
    color: var(--vscode-editor-foreground);
    font-family: var(--vscode-editor-font-family, sans-serif);
    font-size: calc(var(--vscode-editor-font-size, 14px) * 1.05);
    line-height: 1.8;
    padding: 32px 34px;
  }
</style>
</head>
<body>${escapeHtml(message)}</body>
</html>`;
}

/** 纯文本正文按空行/换行切段，统一走 <p> 渲染。 */
function textToHtml(text: string): string {
  return text
    .split(/\n{1,}/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => `<p>${escapeHtml(line)}</p>`)
    .join('');
}

function readerUrlFor(book: Book | undefined, chapter: Chapter): string | undefined {
  return book?.sourceId === 'fanqie' ? `https://fanqienovel.com/reader/${chapter.id}` : undefined;
}

function createNonce(): string {
  return crypto.randomBytes(16).toString('base64');
}

function hash(value: string): string {
  return crypto.createHash('sha1').update(value).digest('hex').slice(0, 16);
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

async function pathExists(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}
