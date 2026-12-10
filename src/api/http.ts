import * as http from 'node:http';
import * as https from 'node:https';
import { CancellationError, NovelError, isCancellation, isRetryable } from '../errors';

export interface RequestOptions {
  readonly timeoutMs: number;
  readonly retries: number;
  readonly headers?: Record<string, string>;
  readonly signal?: AbortSignal;
}

interface RawResponse {
  readonly status: number;
  readonly location?: string;
  readonly body: Buffer;
}

const MAX_REDIRECTS = 3;
const RETRY_BASE_DELAY_MS = 400;
const RETRY_MAX_DELAY_MS = 4000;

export async function getJson(url: string, options: RequestOptions): Promise<unknown> {
  const body = await getText(url, options);
  try {
    return JSON.parse(body) as unknown;
  } catch (error) {
    throw new NovelError('parse', '接口返回的内容不是合法 JSON，可能被风控拦截，请稍后重试。', { cause: error });
  }
}

/** 空响应体视为“接口无数据”，返回 undefined 而不是解析失败。 */
export async function getJsonOrUndefined(url: string, options: RequestOptions): Promise<unknown> {
  const body = await getText(url, options);
  if (body.trim().length === 0) {
    return undefined;
  }

  try {
    return JSON.parse(body) as unknown;
  } catch (error) {
    throw new NovelError('parse', '接口返回的内容不是合法 JSON，可能被风控拦截，请稍后重试。', { cause: error });
  }
}

export async function getText(url: string, options: RequestOptions): Promise<string> {
  return requestText(url, options, MAX_REDIRECTS);
}

/** 下载二进制资源（如站点字体文件）。 */
export async function getBuffer(url: string, options: RequestOptions): Promise<Buffer> {
  return requestBuffer(url, options, MAX_REDIRECTS);
}

async function requestText(url: string, options: RequestOptions, redirectsLeft: number): Promise<string> {
  const attempt = async (): Promise<string> => {
    const response = await send(url, options);

    if (isRedirect(response.status) && response.location && redirectsLeft > 0) {
      return requestText(resolveUrl(response.location, url), options, redirectsLeft - 1);
    }

    assertSuccessful(response);
    return response.body.toString('utf8');
  };

  return withRetry(attempt, options);
}

async function requestBuffer(url: string, options: RequestOptions, redirectsLeft: number): Promise<Buffer> {
  const attempt = async (): Promise<Buffer> => {
    const response = await send(url, options);

    if (isRedirect(response.status) && response.location && redirectsLeft > 0) {
      return requestBuffer(resolveUrl(response.location, url), options, redirectsLeft - 1);
    }

    assertSuccessful(response);
    return response.body;
  };

  return withRetry(attempt, options);
}

function isRedirect(status: number): boolean {
  return status >= 300 && status < 400;
}

function assertSuccessful(response: RawResponse): void {
  const { status } = response;

  if (status === 401 || status === 403) {
    throw new NovelError('auth', `番茄小说拒绝了请求（HTTP ${status}），该内容可能需要登录后访问，请更新登录 Cookie。`);
  }
  if (status === 429) {
    throw new NovelError('rate-limit', '请求过于频繁已被限流（HTTP 429），请稍后重试。', { retryable: true });
  }
  if (status >= 500) {
    throw new NovelError('http', `番茄小说服务端异常（HTTP ${status}）。`, { retryable: true });
  }
  if (status >= 400) {
    throw new NovelError('http', `请求失败（HTTP ${status}）。`);
  }
}

function send(url: string, options: RequestOptions): Promise<RawResponse> {
  return new Promise<RawResponse>((resolve, reject) => {
    const target = new URL(url);
    const transport = target.protocol === 'http:' ? http : https;

    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    let onAbort: (() => void) | undefined;

    const cleanup = (): void => {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      if (onAbort) {
        options.signal?.removeEventListener('abort', onAbort);
        onAbort = undefined;
      }
    };

    const settle = (action: () => void): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      action();
    };

    const request = transport.request(
      target,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json, text/plain, */*',
          'Accept-Encoding': 'identity',
          'Accept-Language': 'zh-CN,zh;q=0.9',
          ...options.headers,
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () =>
          settle(() =>
            resolve({
              status: response.statusCode ?? 0,
              location: firstHeaderValue(response.headers.location),
              body: Buffer.concat(chunks),
            }),
          ),
        );
        response.on('error', (error) => settle(() => reject(toNetworkError(error))));
      },
    );

    timer = setTimeout(() => {
      request.destroy(new NovelError('timeout', `请求超时（${options.timeoutMs} 毫秒）。`, { retryable: true }));
    }, options.timeoutMs);

    onAbort = () => request.destroy(new CancellationError());
    options.signal?.addEventListener('abort', onAbort, { once: true });
    if (options.signal?.aborted) {
      onAbort();
    }

    request.on('error', (error) => {
      settle(() => reject(error instanceof NovelError || error instanceof CancellationError ? error : toNetworkError(error)));
    });
    request.end();
  });
}

function resolveUrl(location: string, base: string): string {
  try {
    return new URL(location, base).toString();
  } catch {
    throw new NovelError('http', '服务端返回了无法解析的跳转地址。');
  }
}

function firstHeaderValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function toNetworkError(error: unknown): NovelError | CancellationError {
  if (error instanceof NovelError || error instanceof CancellationError) {
    return error;
  }

  const code = readErrorCode(error);
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return new NovelError('network', '无法解析番茄小说域名，请检查网络或 DNS 设置。', { cause: error, retryable: true });
  }
  if (code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'ETIMEDOUT' || code === 'EPIPE') {
    return new NovelError('network', '与番茄小说的连接被中断，请检查网络或代理设置。', { cause: error, retryable: true });
  }
  return new NovelError('network', `网络请求失败${code ? `（${code}）` : ''}，请检查网络后重试。`, {
    cause: error,
    retryable: true,
  });
}

function readErrorCode(error: unknown): string {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return '';
  }
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : '';
}

async function withRetry<T>(attempt: () => Promise<T>, options: RequestOptions): Promise<T> {
  const maxAttempts = Math.max(1, options.retries + 1);

  for (let index = 0; ; index++) {
    try {
      return await attempt();
    } catch (error) {
      const canRetry = index + 1 < maxAttempts && isRetryable(error) && !isCancellation(error);
      if (!canRetry) {
        throw error;
      }
      await delay(backoffDelay(index), options.signal);
    }
  }
}

function backoffDelay(attemptIndex: number): number {
  const base = Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * 2 ** attemptIndex);
  return Math.round(base * (0.5 + Math.random() * 0.5));
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new CancellationError());
      return;
    }

    let timer: NodeJS.Timeout | undefined;
    const onAbort = (): void => {
      if (timer) {
        clearTimeout(timer);
      }
      reject(new CancellationError());
    };

    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
