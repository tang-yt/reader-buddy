import { CdpConnection } from './cdp';
import {
  delay,
  findBrowserExecutable,
  findFreePort,
  killBrowser,
  launchBrowser,
  waitForDebuggerUrl,
} from './browserProcess';

const LOGIN_URL = 'https://fanqienovel.com/';
const COOKIE_DOMAIN_HINT = 'fanqienovel.com';
const LOGIN_COOKIE_NAMES = ['sessionid', 'sessionid_ss', 'sid_tt', 'sid_guard', 'uid_tt'];
const POLL_INTERVAL_MS = 2000;
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;

export interface BrowserCookieOptions {
  /** 浏览器独立的用户数据目录，保留后可免重复登录。 */
  readonly profileDir: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly onStatus?: (message: string) => void;
}

export class BrowserLoginError extends Error {}

interface CookieEntry {
  readonly name: string;
  readonly value: string;
  readonly domain: string;
}

interface CookiesResult {
  readonly cookies?: CookieEntry[];
}

/**
 * 拉起一个受控浏览器让用户登录，登录态出现后自动读取并返回 Cookie。
 * 返回 undefined 表示用户取消或超时。
 */
export async function captureCookieByBrowser(options: BrowserCookieOptions): Promise<string | undefined> {
  const executable = findBrowserExecutable();
  if (!executable) {
    throw new BrowserLoginError('没有找到 Chrome / Edge / Chromium，请安装其中之一，或改用“手动粘贴 Cookie”。');
  }

  const port = await findFreePort();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  options.onStatus?.('正在启动浏览器…');

  const child = launchBrowser(executable, [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${options.profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-sync',
    LOGIN_URL,
  ]);

  try {
    let wsUrl: string;
    try {
      wsUrl = await waitForDebuggerUrl(port, options.signal);
    } catch (error) {
      throw new BrowserLoginError(`无法启动浏览器调试连接：${error instanceof Error ? error.message : '未知错误'}`);
    }

    options.onStatus?.('请在浏览器中完成登录…');
    const connection = await CdpConnection.connect(wsUrl);
    try {
      return await pollLoginCookie(connection, { ...options, timeoutMs });
    } finally {
      connection.close();
    }
  } finally {
    killBrowser(child);
  }
}

async function pollLoginCookie(
  connection: CdpConnection,
  options: BrowserCookieOptions & { timeoutMs: number },
): Promise<string | undefined> {
  const deadline = Date.now() + options.timeoutMs;

  while (Date.now() < deadline) {
    if (options.signal?.aborted) {
      return undefined;
    }

    const cookies = await readCookies(connection);
    if (cookies.length > 0 && isLoggedIn(cookies)) {
      options.onStatus?.('已获取登录态，正在保存…');
      return buildCookieHeader(cookies);
    }

    await delay(POLL_INTERVAL_MS, options.signal);
  }

  options.onStatus?.('等待登录超时。');
  return undefined;
}

async function readCookies(connection: CdpConnection): Promise<CookieEntry[]> {
  try {
    const result = await connection.send<CookiesResult>('Storage.getCookies', {});
    return (result.cookies ?? []).filter((cookie) => cookie.value.length > 0);
  } catch {
    return [];
  }
}

/** 出现任一抖音 / 番茄的会话 Cookie 即视为登录成功。 */
function isLoggedIn(cookies: readonly CookieEntry[]): boolean {
  return cookies.some((cookie) => LOGIN_COOKIE_NAMES.includes(cookie.name));
}

/**
 * 组装 Cookie 头：番茄域下的 Cookie 全量带上，
 * 会话 Cookie 若落在抖音 passport 域下也一并携带（同一套账号体系）。
 */
function buildCookieHeader(cookies: readonly CookieEntry[]): string {
  const seen = new Map<string, string>();
  for (const cookie of cookies) {
    const isFanqie = cookie.domain.includes(COOKIE_DOMAIN_HINT);
    if (isFanqie || LOGIN_COOKIE_NAMES.includes(cookie.name)) {
      seen.set(cookie.name, cookie.value);
    }
  }

  return [...seen].map(([name, value]) => `${name}=${value}`).join('; ');
}
