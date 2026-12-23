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
/** 页面上最多保留多少章，超出后回收最早的（可继续无限下滑）。 */
const MAX_SECTIONS = 12;

export interface LoadedChapter {
  readonly chapter: Chapter;
  readonly render: ChapterRender;
}

/** 由 Reader 注入：连续滚动时按需取下一章、以及同步当前可见章节。 */
export interface WebviewHooks {
  loadChapter: (bookId: string, chapterId: string) => Promise<LoadedChapter | undefined>;
  onVisibleChapter: (bookId: string, chapterId: string) => void;
}

export interface WebviewReaderDeps {
  /** 字体缓存目录（globalStorage 下）。 */
  readonly fontsDir: vscode.Uri;
  readonly hooks: WebviewHooks;
}

interface Session {
  readonly book?: Book;
  readonly chapters: readonly Chapter[];
  readonly fontUri?: vscode.Uri;
  readonly loaded: Chapter[];
  readonly initial: LoadedChapter;
  ready: boolean;
}

/**
 * 阅读面板：把书源给的正文渲染出来。
 * 章节以「连续滚动」方式拼接 —— 滑到底会自动追加下一章，不再跳章重置滚动位置。
 */
export class WebviewReader implements ChapterRenderer, vscode.Disposable {
  private panel?: vscode.WebviewPanel;
  private session?: Session;
  private readonly fonts = new Map<string, vscode.Uri>();
  private renderSeq = 0;
  private loadingNext = false;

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

    const fontUri = await this.ensureFont(render.font);
    if (seq !== this.renderSeq) {
      return;
    }

    this.session = {
      book,
      chapters,
      fontUri,
      loaded: [chapter],
      initial: { chapter, render },
      ready: false,
    };
    this.loadingNext = false;
    panel.title = book ? `ReaderBuddy · ${book.name}` : 'ReaderBuddy';
    panel.webview.html = renderShell(panel.webview, { fontUri, fontFamily: render.font?.family });
    panel.reveal(undefined, true);

    // ready 消息可能已经在回来的路上，这里补一次推送
    if (this.session.ready) {
      this.postInitial(this.session);
    }
  }

  showMessage(message: string): void {
    const panel = this.ensurePanel();
    this.renderSeq += 1;
    this.session = undefined;
    panel.webview.html = renderNoticeHtml(panel.webview, message);
  }

  dispose(): void {
    this.panel?.dispose();
    this.panel = undefined;
    this.session = undefined;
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
      this.session = undefined;
    });

    panel.webview.onDidReceiveMessage((message: unknown) => {
      void this.handleMessage(message);
    });

    this.panel = panel;
    return panel;
  }

  private postInitial(session: Session): void {
    const { book, chapters, initial } = session;
    const position = chapters.findIndex((item) => item.id === initial.chapter.id);
    const bookLine = book ? `《${book.name}》${book.author ? `　·　${book.author}` : ''}` : '';

    this.post({
      type: 'reset',
      bookLine,
      html: this.composeSection(book, initial.chapter, chapters, initial.render, position),
      hasPrev: position > 0,
      hasMore: position >= 0 && position < chapters.length - 1,
    });
  }

  private async handleMessage(message: unknown): Promise<void> {
    const payload = typeof message === 'object' && message !== null ? (message as Record<string, unknown>) : {};

    if (payload.type === 'ready') {
      const session = this.session;
      if (!session) {
        return;
      }
      session.ready = true;
      this.postInitial(session);
      return;
    }

    if (payload.type === 'needNext') {
      await this.appendNext();
      return;
    }

    if (payload.type === 'activeChapter' && typeof payload.chapterId === 'string') {
      const book = this.session?.book;
      if (book) {
        this.deps.hooks.onVisibleChapter(book.id, payload.chapterId);
      }
      return;
    }

    if (payload.type === 'openExternal') {
      await this.openExternal(payload.url);
      return;
    }

    if (payload.type === 'prev') {
      await vscode.commands.executeCommand('reader.prevChapter');
      return;
    }

    if (payload.type === 'reload') {
      await vscode.commands.executeCommand('reader.reloadChapter');
      return;
    }

    if (payload.type === 'catalog') {
      await vscode.commands.executeCommand('reader.openCatalog');
    }
  }

  /** 连续滚动到末尾时追加下一章。 */
  private async appendNext(): Promise<void> {
    const session = this.session;
    if (!session || !session.book || this.loadingNext) {
      return;
    }

    const last = session.loaded[session.loaded.length - 1];
    const position = session.chapters.findIndex((item) => item.id === last?.id);
    const next = position >= 0 ? session.chapters[position + 1] : undefined;
    if (!next) {
      this.post({ type: 'noMore' });
      return;
    }

    this.loadingNext = true;
    try {
      const loaded = await this.deps.hooks.loadChapter(session.book.id, next.id);
      if (!loaded || this.session !== session) {
        return;
      }

      session.loaded.push(loaded.chapter);
      this.post({
        type: 'append',
        html: this.composeSection(session.book, loaded.chapter, session.chapters, loaded.render, position + 1),
      });

      // 回收最早的章节，保证 DOM 不无限增长，同时不影响继续下滑
      if (session.loaded.length > MAX_SECTIONS) {
        session.loaded.shift();
        this.post({ type: 'trim', hasPrev: true });
      }
    } catch (error) {
      logWarn(`追加下一章失败：${describeError(error)}`);
      this.post({ type: 'hint', message: describeError(error) });
    } finally {
      this.loadingNext = false;
    }
  }

  private composeSection(
    book: Book | undefined,
    chapter: Chapter,
    chapters: readonly Chapter[],
    render: ChapterRender,
    position: number,
  ): string {
    const hasNext = position >= 0 && position < chapters.length - 1;
    const previewOnly = chapter.locked || render.previewOnly === true;
    const bodyHtml = render.html ?? textToHtml(render.text ?? '');
    const renderedChars = bodyHtml.replace(/<[^>]*>/g, '').length;
    const readerUrl = book?.sourceId === 'fanqie' ? `https://fanqienovel.com/reader/${chapter.id}` : undefined;

    const meta = [
      position >= 0 ? `第 ${position + 1} / ${chapters.length} 章` : '',
      previewOnly ? '试读片段' : '',
    ]
      .filter((part) => part.length > 0)
      .join('　·　');

    const banner =
      previewOnly && readerUrl
        ? `<div class="preview">
  <span>本章为试读片段：数据源只下发了前 ${renderedChars} 字，完整内容需在对应客户端内阅读。</span>
  <button class="link" data-url="${escapeHtml(readerUrl)}">在浏览器打开本章</button>
</div>`
        : '';

    return `<section class="chapter" data-chapter-id="${escapeHtml(chapter.id)}">
  <div class="chapter-head">
    <h2>${escapeHtml(chapter.title)}</h2>
    <div class="meta">${escapeHtml(meta)}${meta.length > 0 && !hasNext ? '　·　全书完' : ''}</div>
  </div>
  ${banner}
  <div class="content">${bodyHtml}</div>
</section>`;
  }

  private post(message: Record<string, unknown>): void {
    void this.panel?.webview.postMessage(message);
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

interface ShellOptions {
  readonly fontUri?: vscode.Uri;
  readonly fontFamily?: string;
}

function renderShell(webview: vscode.Webview, options: ShellOptions): string {
  const fontFace = options.fontUri
    ? `@font-face{font-family:'${FONT_FAMILY_ALIAS}';src:url('${webview.asWebviewUri(options.fontUri)}') format('woff2');font-weight:400;font-display:block;}`
    : '';
  const fontFamily = options.fontUri ? `'${FONT_FAMILY_ALIAS}', ${options.fontFamily ?? 'serif'}` : 'inherit';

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
  html, body { margin: 0; padding: 0; overflow-anchor: none; }
  body {
    background: var(--vscode-editor-background);
    color: var(--vscode-editor-foreground);
    font-family: var(--vscode-editor-font-family, -apple-system), 'PingFang SC', 'Microsoft YaHei', sans-serif;
    font-size: calc(var(--vscode-editor-font-size, 14px) * 1.15);
    line-height: 1.95;
    -webkit-font-smoothing: antialiased;
  }
  .page { max-width: 42em; margin: 0 auto; padding: 28px 34px 120px; }
  .book { font-size: 0.8em; opacity: 0.6; margin-bottom: 26px; }
  .chapter + .chapter { margin-top: 56px; border-top: 1px solid var(--vscode-editorWidget-border, rgba(128,128,128,0.25)); padding-top: 40px; }
  .chapter-head h2 { font-size: 1.12em; margin: 0 0 6px; font-weight: 600; }
  .meta { font-size: 0.72em; opacity: 0.45; margin-bottom: 22px; }
  .preview {
    display: flex; gap: 12px; align-items: center; justify-content: space-between;
    margin: 0 0 20px; padding: 10px 14px;
    border-left: 3px solid var(--vscode-editorWarning-foreground, #d18616);
    background: var(--vscode-inputValidation-warningBackground, rgba(209,134,22,0.12));
    font-size: 0.8em; line-height: 1.6;
  }
  .content { font-family: ${fontFamily}; }
  .content p { margin: 0 0 0.85em; text-indent: 2em; }
  .sentinel {
    min-height: 72px; display: flex; align-items: center; justify-content: center;
    font-size: 0.76em; opacity: 0.45; padding: 20px 0 8px;
  }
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
  button.link { padding: 2px 10px; font-size: 11px; }
</style>
</head>
<body>
<div class="page">
  <div class="book" id="bookLine"></div>
  <div id="sections"></div>
  <div class="sentinel" id="sentinel">正在加载…</div>
</div>
<div class="nav">
  <button id="prev" disabled>上一章</button>
  <button id="catalog">目录</button>
  <button id="reload">重新加载</button>
  <button id="next">下一章</button>
</div>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const sectionsEl = document.getElementById('sections');
  const sentinel = document.getElementById('sentinel');
  const prevBtn = document.getElementById('prev');
  const nextBtn = document.getElementById('next');

  let hasPrev = false;
  let hasMore = true;
  let loading = false;
  let activeId = null;

  const post = (message) => vscode.postMessage(message);

  function reset() {
    sectionsEl.innerHTML = '';
    window.scrollTo(0, 0);
    document.documentElement.scrollTop = 0;
  }

  function bindLinks(root) {
    root.querySelectorAll('button.link[data-url]').forEach((button) => {
      button.addEventListener('click', () => post({ type: 'openExternal', url: button.dataset.url }));
    });
  }

  function append(html, isReset) {
    if (isReset) {
      reset();
    }
    sectionsEl.insertAdjacentHTML('beforeend', html);
    bindLinks(sectionsEl);
    observeSections();
    updateButtons();
    loading = false;
    sentinel.textContent = hasMore ? '继续下滑加载下一章' : '已是最后一章';
  }

  function updateButtons() {
    const sections = [...sectionsEl.querySelectorAll('section.chapter')];
    prevBtn.disabled = !hasPrev && sections.length <= 1;
    nextBtn.disabled = !hasMore && sections.length <= 1;
  }

  let observer;
  function observeSections() {
    if (!observer) {
      observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const id = entry.target.dataset.chapterId;
            if (id && id !== activeId) {
              activeId = id;
              post({ type: 'activeChapter', chapterId: id });
            }
          }
        },
        { rootMargin: '-15% 0px -70% 0px' },
      );
    }
    sectionsEl.querySelectorAll('section.chapter').forEach((section) => observer.observe(section));
  }

  new IntersectionObserver(
    (entries) => {
      if (!entries[0].isIntersecting || loading || !hasMore) return;
      loading = true;
      sentinel.textContent = '正在加载下一章…';
      post({ type: 'needNext' });
    },
    { rootMargin: '400px 0px' },
  ).observe(sentinel);

  function currentSection() {
    const sections = [...sectionsEl.querySelectorAll('section.chapter')];
    if (sections.length === 0) return undefined;
    return sections.find((section) => section.dataset.chapterId === activeId) ?? sections[sections.length - 1];
  }

  function scrollToSection(section) {
    if (!section) return;
    const top = section.getBoundingClientRect().top + window.scrollY - 8;
    window.scrollTo({ top, behavior: 'smooth' });
  }

  prevBtn.addEventListener('click', () => {
    const sections = [...sectionsEl.querySelectorAll('section.chapter')];
    const index = sections.indexOf(currentSection());
    if (index > 0) {
      scrollToSection(sections[index - 1]);
      return;
    }
    if (!hasPrev) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    post({ type: 'prev' });
  });

  nextBtn.addEventListener('click', () => {
    const sections = [...sectionsEl.querySelectorAll('section.chapter')];
    const index = sections.indexOf(currentSection());
    if (index >= 0 && index < sections.length - 1) {
      scrollToSection(sections[index + 1]);
      return;
    }
    if (!hasMore) {
      sentinel.textContent = '已是最后一章';
      return;
    }
    loading = true;
    sentinel.textContent = '正在加载下一章…';
    post({ type: 'needNext' });
  });

  document.getElementById('catalog').addEventListener('click', () => post({ type: 'catalog' }));
  document.getElementById('reload').addEventListener('click', () => post({ type: 'reload' }));

  window.addEventListener('message', (event) => {
    const message = event.data || {};
    if (message.type === 'reset') {
      hasPrev = !!message.hasPrev;
      hasMore = message.hasMore !== false;
      append(message.html, true);
      if (message.bookLine) document.getElementById('bookLine').textContent = message.bookLine;
    } else if (message.type === 'append') {
      hasMore = true;
      append(message.html, false);
    } else if (message.type === 'trim') {
      const first = sectionsEl.querySelector('section.chapter');
      if (first) {
        const removedId = first.dataset.chapterId;
        const next = first.nextElementSibling;
        const anchorTop = next ? next.getBoundingClientRect().top : 0;
        first.remove();
        // 移除上方章节后按紧随其后的章节位移补偿，阅读位置才不会跳
        // （浏览器自动滚动锚定已通过 overflow-anchor: none 关闭，否则会双重补偿导致回跳一章）
        if (next) {
          const shift = next.getBoundingClientRect().top - anchorTop;
          if (shift !== 0) window.scrollBy(0, shift);
        }
        if (activeId === removedId) {
          activeId = next ? next.dataset.chapterId : null;
        }
      }
      if (message.hasPrev) hasPrev = true;
      updateButtons();
    } else if (message.type === 'noMore') {
      hasMore = false;
      loading = false;
      sentinel.textContent = '已是最后一章';
      updateButtons();
    } else if (message.type === 'hint') {
      loading = false;
      sentinel.textContent = message.message || '';
    } else if (message.type === 'prev') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  });

  post({ type: 'ready' });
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

/** 纯文本正文按换行切段，统一走 <p> 渲染。 */
function textToHtml(text: string): string {
  return text
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => `<p>${escapeHtml(line)}</p>`)
    .join('');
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
