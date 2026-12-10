import * as vscode from 'vscode';

let channel: vscode.OutputChannel | undefined;

export function initLogger(context: vscode.ExtensionContext): void {
  channel = vscode.window.createOutputChannel('番茄小说');
  context.subscriptions.push(channel);
}

export function logInfo(message: string): void {
  channel?.appendLine(`[INFO] ${timestamp()} ${message}`);
}

export function logWarn(message: string): void {
  channel?.appendLine(`[WARN] ${timestamp()} ${message}`);
}

export function logError(message: string, error?: unknown): void {
  const detail = error instanceof Error ? `\n${error.stack ?? error.message}` : error === undefined ? '' : `\n${String(error)}`;
  channel?.appendLine(`[ERROR] ${timestamp()} ${message}${detail}`);
}

export function showLog(): void {
  channel?.show(true);
}

function timestamp(): string {
  return new Date().toISOString();
}
