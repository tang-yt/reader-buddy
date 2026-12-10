import * as vscode from 'vscode';

/** 状态栏里的登录态，点击进入账号菜单。 */
export class AccountStatusBar implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem;

  constructor() {
    this.item = vscode.window.createStatusBarItem('reader.account', vscode.StatusBarAlignment.Right, 99);
    this.item.name = '番茄小说账号';
  }

  update(loggedIn: boolean): void {
    this.item.text = loggedIn ? '$(account) 番茄：已登录' : '$(account) 番茄：未登录';
    this.item.command = loggedIn ? 'reader.account' : 'reader.login';
    this.item.tooltip = loggedIn ? '已登录番茄小说，点击管理账号' : '未登录番茄小说，点击登录';
    this.item.show();
  }

  dispose(): void {
    this.item.dispose();
  }
}
