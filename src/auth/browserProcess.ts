import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { get } from 'node:http';
import { createServer } from 'node:net';
import { platform } from 'node:os';

export const DEBUGGER_READY_TIMEOUT_MS = 25000;

const CANDIDATE_BROWSERS: Record<string, readonly string[]> = {
  darwin: [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  ],
  win32: [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ],
  linux: [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
  ],
};

export function findBrowserExecutable(): string | undefined {
  const override = process.env.FANQIE_BROWSER_PATH;
  if (override && existsSync(override)) {
    return override;
  }

  const candidates = CANDIDATE_BROWSERS[platform()] ?? [];
  return candidates.find((candidate) => existsSync(candidate));
}

export function launchBrowser(executable: string, args: readonly string[]): ChildProcess {
  return spawn(executable, [...args], { stdio: 'ignore' });
}

export async function findFreePort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

/** 轮询 /json/version，返回浏览器级 WebSocket 调试地址。 */
export function waitForDebuggerUrl(port: number, signal?: AbortSignal): Promise<string> {
  const endpoint = `http://127.0.0.1:${port}/json/version`;
  const deadline = Date.now() + DEBUGGER_READY_TIMEOUT_MS;

  return new Promise<string>((resolve, reject) => {
    const attempt = (): void => {
      if (signal?.aborted) {
        reject(new Error('浏览器操作已取消'));
        return;
      }
      if (Date.now() > deadline) {
        reject(new Error('浏览器未能开启调试端口，可能被安全软件拦截'));
        return;
      }

      const request = get(endpoint, { timeout: 2000 }, (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => {
          try {
            const info = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { webSocketDebuggerUrl?: string };
            if (info.webSocketDebuggerUrl) {
              resolve(info.webSocketDebuggerUrl);
              return;
            }
          } catch {
            // 继续重试
          }
          setTimeout(attempt, 500);
        });
      });

      request.on('timeout', () => request.destroy());
      request.on('error', () => setTimeout(attempt, 500));
    };

    attempt();
  });
}

export function killBrowser(child: ChildProcess | undefined): void {
  if (!child || child.killed || child.exitCode !== null) {
    return;
  }

  try {
    child.kill();
  } catch {
    // 进程可能已退出
  }
}

export function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
