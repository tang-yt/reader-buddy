import * as vscode from 'vscode';

export function withProgress<T>(
  title: string,
  task: (token: vscode.CancellationToken) => Promise<T>,
): Thenable<T> {
  return vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title, cancellable: true },
    (_progress, token) => task(token),
  );
}

/** 把 VS Code 的取消令牌桥接成 fetch 风格的 AbortSignal。 */
export function toAbortSignal(token?: vscode.CancellationToken): AbortSignal | undefined {
  if (!token) {
    return undefined;
  }

  const controller = new AbortController();
  if (token.isCancellationRequested) {
    controller.abort();
    return controller.signal;
  }

  const subscription = token.onCancellationRequested(() => {
    subscription.dispose();
    controller.abort();
  });

  return controller.signal;
}
