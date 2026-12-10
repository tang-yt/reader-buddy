import * as vscode from 'vscode';
import { NovelError, describeError, isCancellation } from '../errors';
import { logError, showLog } from '../logger';

const LOG_ACTION = '查看日志';
const COOKIE_ACTION = '登录番茄小说';

/** 统一的命令错误出口：取消静默，其余记录日志并给出可执行的下一步。 */
export function reportError(source: string, error: unknown): void {
  if (isCancellation(error)) {
    return;
  }

  logError(`${source} 执行失败`, error);

  const needsCredential = error instanceof NovelError && error.code === 'auth';
  const actions = needsCredential ? [COOKIE_ACTION, LOG_ACTION] : [LOG_ACTION];

  void vscode.window.showErrorMessage(`番茄小说：${describeError(error)}`, ...actions).then(async (choice) => {
    if (choice === COOKIE_ACTION) {
      await vscode.commands.executeCommand('reader.login');
      return;
    }
    if (choice === LOG_ACTION) {
      showLog();
    }
  });
}
