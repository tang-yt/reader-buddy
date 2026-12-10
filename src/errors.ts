export type NovelErrorCode =
  | 'network'
  | 'timeout'
  | 'auth'
  | 'rate-limit'
  | 'http'
  | 'api'
  | 'parse'
  | 'not-found';

interface NovelErrorOptions {
  cause?: unknown;
  retryable?: boolean;
}

/** 统一的业务异常，message 直接面向用户展示。 */
export class NovelError extends Error {
  readonly code: NovelErrorCode;
  readonly retryable: boolean;

  constructor(code: NovelErrorCode, message: string, options: NovelErrorOptions = {}) {
    super(message);
    this.name = 'NovelError';
    this.code = code;
    this.retryable = options.retryable ?? false;

    if (options.cause !== undefined) {
      (this as { cause?: unknown }).cause = options.cause;
    }
  }
}

export class CancellationError extends Error {
  constructor() {
    super('操作已取消');
    this.name = 'CancellationError';
  }
}

export function isCancellation(error: unknown): boolean {
  return error instanceof CancellationError || (error instanceof Error && error.name === 'AbortError');
}

export function isRetryable(error: unknown): boolean {
  return error instanceof NovelError && error.retryable;
}

export function describeError(error: unknown): string {
  if (error instanceof NovelError) {
    return error.message;
  }
  if (error instanceof Error) {
    return error.message.trim().length > 0 ? error.message : error.name;
  }
  return String(error);
}
