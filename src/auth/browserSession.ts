import type { ChildProcess } from 'node:child_process';
import { CdpConnection } from './cdp';
import {
  delay,
  findBrowserExecutable,
  findFreePort,
  killBrowser,
  launchBrowser,
  waitForDebuggerUrl,
} from './browserProcess';

const SITE_ORIGIN = 'https://fanqienovel.com';
const SEARCH_API_PATTERN = '/api/author/search/search_book';
const IDLE_CLOSE_MS = 90_000;
const WARMUP_TIMEOUT_MS = 15000;
const WARMUP_POLL_MS = 500;
const SEARCH_TIMEOUT_MS = 15000;
const BODY_WAIT_TIMEOUT_MS = 4000;
const BODY_POLL_MS = 250;
const SEARCH_ATTEMPTS = 3;

interface PageSession {
  readonly connection: CdpConnection;
  readonly sessionId: string;
}

/**
 * 搜索接口要求 a_bogus 签名，只能由站点自身 JS 生成。
 * 这里常驻一个屏幕外的受控浏览器，借页面自己发出的请求读取搜索结果，
 * 空闲一段时间后自动关闭。
 */
export class BrowserSearchWorker {
  private child?: ChildProcess;
  private connection?: CdpConnection;
  private sessionId?: string;
  private idleTimer?: NodeJS.Timeout;
  private connecting?: Promise<void>;
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly profileDir: string,
    private readonly log: (message: string) => void = () => undefined,
  ) {}

  /** 返回搜索接口的原始 JSON，交由上层统一解析。 */
  search(keyword: string, signal?: AbortSignal): Promise<unknown | undefined> {
    return this.enqueue(async () => {
      const session = await this.ensureSession(signal);
      this.touch();

      try {
        return await this.captureSearch(session, keyword);
      } finally {
        this.touch();
      }
    });
  }

  close(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }

    this.connection?.close();
    this.connection = undefined;
    this.sessionId = undefined;
    killBrowser(this.child);
    this.child = undefined;
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = this.chain.then(task, task);
    this.chain = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /** 站点刚启动时首个搜索请求常被风控返回空体，这里做少量重试。 */
  private async captureSearch(session: PageSession, keyword: string): Promise<unknown | undefined> {
    for (let attempt = 1; attempt <= SEARCH_ATTEMPTS; attempt += 1) {
      const text = await this.navigateAndRead(session, keyword);
      if (text.trim().length > 0) {
        try {
          return JSON.parse(text) as unknown;
        } catch {
          return undefined;
        }
      }

      this.log(`第 ${attempt} 次搜索未取到响应体，重试`);
      await delay(600);
    }

    return undefined;
  }

  private async navigateAndRead(session: PageSession, keyword: string): Promise<string> {
    const { connection, sessionId } = session;

    const responseReady = connection.waitForEvent(
      'Network.responseReceived',
      (params) => isSearchResponse(params),
      SEARCH_TIMEOUT_MS,
    );

    const navigation = connection
      .send('Page.navigate', { url: `${SITE_ORIGIN}/search/${encodeURIComponent(keyword)}` }, sessionId)
      .catch(() => undefined);

    const event = await responseReady;
    await navigation;

    const requestId = typeof event.requestId === 'string' ? event.requestId : undefined;
    if (!requestId) {
      return '';
    }

    return readResponseBody(connection, requestId, sessionId);
  }

  private async ensureSession(signal?: AbortSignal): Promise<PageSession> {
    if (this.connection && this.sessionId) {
      return { connection: this.connection, sessionId: this.sessionId };
    }

    if (!this.connecting) {
      this.connecting = this.connect(signal).finally(() => {
        this.connecting = undefined;
      });
    }
    await this.connecting;

    if (!this.connection || !this.sessionId) {
      throw new Error('受控浏览器启动失败');
    }
    return { connection: this.connection, sessionId: this.sessionId };
  }

  private async connect(signal?: AbortSignal): Promise<void> {
    const executable = findBrowserExecutable();
    if (!executable) {
      throw new Error('没有找到 Chrome / Edge / Chromium');
    }

    const port = await findFreePort();
    this.child = launchBrowser(executable, [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${this.profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-sync',
      '--window-position=-3000,-3000',
      '--window-size=1000,720',
      SITE_ORIGIN,
    ]);

    try {
      const wsUrl = await waitForDebuggerUrl(port, signal);
      const connection = await CdpConnection.connect(wsUrl);

      const targets = await connection.send<{ targetInfos?: { targetId: string; type: string; url: string }[] }>(
        'Target.getTargets',
      );
      const pages = (targets.targetInfos ?? []).filter((target) => target.type === 'page');
      const page = pages.find((target) => target.url.includes('fanqienovel')) ?? pages[0];
      if (!page) {
        throw new Error('浏览器没有可用页面');
      }

      const attached = await connection.send<{ sessionId: string }>('Target.attachToTarget', {
        targetId: page.targetId,
        flatten: true,
      });
      const sessionId = attached.sessionId;

      await connection.send('Network.enable', {}, sessionId);
      await connection.send('Page.enable', {}, sessionId);

      this.connection = connection;
      this.sessionId = sessionId;

      // 首页预热：等 ttwid / novel_web_id 落地，否则搜索接口会返回空体
      await this.waitWarmCookies(connection, signal);
    } catch (error) {
      this.close();
      throw error;
    }
  }

  private async waitWarmCookies(connection: CdpConnection, signal?: AbortSignal): Promise<void> {
    const deadline = Date.now() + WARMUP_TIMEOUT_MS;

    while (Date.now() < deadline) {
      const names = await readCookieNames(connection);
      if (names.includes('ttwid') && names.includes('novel_web_id')) {
        return;
      }
      await delay(WARMUP_POLL_MS, signal);
    }

    this.log(`浏览器预热超时，现有 Cookie：${(await readCookieNames(connection)).join(',')}`);
  }

  private touch(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
    }
    this.idleTimer = setTimeout(() => this.close(), IDLE_CLOSE_MS);
    this.idleTimer.unref?.();
  }
}

function isSearchResponse(params: Record<string, unknown>): boolean {
  const response = params.response;
  if (typeof response !== 'object' || response === null) {
    return false;
  }

  const info = response as { url?: unknown; status?: unknown; mimeType?: unknown };
  const url = typeof info.url === 'string' ? info.url : '';
  const mimeType = typeof info.mimeType === 'string' ? info.mimeType : '';

  return info.status === 200 && url.includes(SEARCH_API_PATTERN) && mimeType.includes('json');
}

/** 响应体要等加载完成才可读，这里做短轮询。 */
async function readResponseBody(connection: CdpConnection, requestId: string, sessionId: string): Promise<string> {
  const deadline = Date.now() + BODY_WAIT_TIMEOUT_MS;

  while (Date.now() < deadline) {
    try {
      const body = await connection.send<{ body?: string; base64Encoded?: boolean }>(
        'Network.getResponseBody',
        { requestId },
        sessionId,
      );
      const text = body?.base64Encoded ? Buffer.from(body.body ?? '', 'base64').toString('utf8') : (body?.body ?? '');
      if (text.length > 0) {
        return text;
      }
    } catch {
      // 资源尚未就绪，稍后重试
    }
    await delay(BODY_POLL_MS);
  }

  return '';
}

async function readCookieNames(connection: CdpConnection): Promise<string[]> {
  try {
    const result = await connection.send<{ cookies?: { name: string; domain: string }[] }>(
      'Storage.getCookies',
      {},
    );
    return (result.cookies ?? [])
      .filter((cookie) => cookie.domain.includes('fanqienovel.com'))
      .map((cookie) => cookie.name);
  } catch {
    return [];
  }
}
