import * as vscode from 'vscode';

/** 视图中的提示项，可挂一个命令作为可点击的下一步操作。 */
export function createPlaceholder(label: string, description?: string, command?: string): vscode.TreeItem {
  const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
  item.description = description;
  item.iconPath = new vscode.ThemeIcon('info');
  item.contextValue = 'readerBuddy.placeholder';

  if (command) {
    item.command = { command, title: label };
  }

  return item;
}
