import * as vscode from 'vscode';

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

export interface Settings {
  readonly timeoutMs: number;
  readonly retries: number;
  readonly minRequestIntervalMs: number;
  readonly userAgent: string;
  /** 搜索时是否允许借本机浏览器代跑带签名的请求。 */
  readonly searchViaBrowser: boolean;
}

/** 每次使用都重新读取，保证改配置后立即生效。 */
export function readSettings(): Settings {
  const config = vscode.workspace.getConfiguration('readerBuddy');
  return {
    timeoutMs: readNumber(config, 'requestTimeoutMs', 10000, 1000, 60000),
    retries: readNumber(config, 'maxRetries', 2, 0, 5),
    minRequestIntervalMs: readNumber(config, 'minRequestIntervalMs', 300, 0, 5000),
    userAgent: readString(config, 'userAgent', DEFAULT_USER_AGENT),
    searchViaBrowser: readBoolean(config, 'searchViaBrowser', true),
  };
}

function readNumber(config: vscode.WorkspaceConfiguration, key: string, fallback: number, min: number, max: number): number {
  const raw = config.get<number>(key, fallback);
  const value = typeof raw === 'number' && Number.isFinite(raw) ? raw : fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function readString(config: vscode.WorkspaceConfiguration, key: string, fallback: string): string {
  const raw = config.get<string>(key, fallback);
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : fallback;
}

function readBoolean(config: vscode.WorkspaceConfiguration, key: string, fallback: boolean): boolean {
  const raw = config.get<boolean>(key, fallback);
  return typeof raw === 'boolean' ? raw : fallback;
}
