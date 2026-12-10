import * as vscode from 'vscode';
import { BrowserLoginError, captureCookieByBrowser } from '../auth/browserLogin';
import { describeError, isCancellation } from '../errors';
import { logInfo } from '../logger';
import type { CookieStore } from '../reader/cookieStore';

export const LOGGED_IN_CONTEXT = 'readerBuddy.loggedIn';

const PASTE_ACTION = '手动粘贴 Cookie';

export interface AccountDeps {
  readonly cookieStore: CookieStore;
  readonly profileDir: string;
  /** 登录态变化时通知外层刷新状态栏与菜单。 */
  readonly onStateChanged: (loggedIn: boolean) => void;
}

/** 启动时把登录态同步到 context key，用于控制菜单显示。 */
export async function syncLoginState(deps: AccountDeps): Promise<void> {
  const cookie = await deps.cookieStore.get();
  await applyState(deps, cookie !== undefined);
}

/** 浏览器登录：自动拉起浏览器、读取并保存 Cookie。 */
export async function login(deps: AccountDeps): Promise<void> {
  const controller = new AbortController();

  try {
    await vscode.workspace.fs.createDirectory(vscode.Uri.file(deps.profileDir));

    const cookie = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: '番茄小说登录', cancellable: true },
      async (progress, token) => {
        token.onCancellationRequested(() => controller.abort());
        return captureCookieByBrowser({
          profileDir: deps.profileDir,
          signal: controller.signal,
          onStatus: (message) => progress.report({ message }),
        });
      },
    );

    if (!cookie) {
      void vscode.window.showInformationMessage('已取消登录或等待超时，可稍后重试。');
      return;
    }

    await deps.cookieStore.set(cookie);
    await applyState(deps, true);
    logInfo(`登录成功，已保存 ${cookie.split(';').length} 项 Cookie`);

    const choice = await vscode.window.showInformationMessage('番茄小说已登录。', '重新加载当前章节');
    if (choice === '重新加载当前章节') {
      await vscode.commands.executeCommand('reader.reloadChapter');
    }
  } catch (error) {
    if (isCancellation(error) || controller.signal.aborted) {
      return;
    }

    const message = error instanceof BrowserLoginError ? error.message : `浏览器登录失败：${describeError(error)}`;
    void vscode.window.showErrorMessage(`番茄小说：${message}`, PASTE_ACTION).then(async (choice) => {
      if (choice === PASTE_ACTION) {
        await promptForCookie(deps);
      }
    });
  }
}

/** 已登录时的账号菜单。 */
export async function showAccountMenu(deps: AccountDeps): Promise<void> {
  const picked = await vscode.window.showQuickPick(
    [
      { label: '$(refresh) 重新登录', action: 'relogin' as const },
      { label: '$(sign-out) 退出登录', action: 'logout' as const },
    ],
    { title: '番茄小说账号', placeHolder: '当前：已登录' },
  );

  if (!picked) {
    return;
  }
  if (picked.action === 'relogin') {
    await login(deps);
    return;
  }

  await deps.cookieStore.clear();
  await applyState(deps, false);
  void vscode.window.showInformationMessage('已退出番茄小说登录。');
}

export async function promptForCookie(deps: AccountDeps): Promise<void> {
  const input = await vscode.window.showInputBox({
    title: '粘贴番茄小说 Cookie',
    prompt: '浏览器登录 fanqienovel.com 后，从开发者工具 Network 面板复制请求头里的 Cookie 粘贴到此处。',
    placeHolder: '粘贴 Cookie 字符串',
    password: true,
    ignoreFocusOut: true,
    validateInput: (value) => (value.trim().length > 0 ? undefined : 'Cookie 不能为空'),
  });

  if (!input) {
    return;
  }

  await deps.cookieStore.set(input);
  await applyState(deps, true);
  void vscode.window.showInformationMessage('番茄小说登录 Cookie 已保存。');
}

async function applyState(deps: AccountDeps, loggedIn: boolean): Promise<void> {
  await vscode.commands.executeCommand('setContext', LOGGED_IN_CONTEXT, loggedIn);
  deps.onStateChanged(loggedIn);
}
