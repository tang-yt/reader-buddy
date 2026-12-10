import * as path from 'node:path';
import * as vscode from 'vscode';
import { FanqieClient } from './api/fanqieClient';
import { BrowserSearchWorker } from './auth/browserSession';
import { browseLibrary, openBookFromInput } from './commands/browse';
import { login, showAccountMenu, syncLoginState, type AccountDeps } from './commands/credentials';
import { removeHistoryEntry } from './commands/history';
import { importLocalBooks } from './commands/localImport';
import { searchNovels } from './commands/search';
import { readSettings } from './config';
import { describeError } from './errors';
import { initLogger, logInfo, logWarn } from './logger';
import { CookieStore } from './reader/cookieStore';
import { Reader, type ChapterRef } from './reader/reader';
import { LibraryStore, migrateLegacyState } from './reader/store';
import { WebviewReader, type WebviewHooks } from './reader/webviewReader';
import { FanqieSource } from './sources/fanqieSource';
import { LocalSource } from './sources/localSource';
import { SourceRegistry } from './sources/registry';
import { AccountStatusBar } from './ui/accountBar';
import { reportError } from './ui/feedback';
import { ReaderStatusBar } from './ui/statusBar';
import { CatalogTreeProvider } from './views/catalogTree';
import { HistoryTreeProvider } from './views/historyTree';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  initLogger(context);
  await migrateLegacyState(context.globalState);

  const settings = () => readSettings();
  const store = new LibraryStore(context.globalState);
  const cookieStore = new CookieStore(context.secrets);
  const searchWorker = new BrowserSearchWorker(searchProfileDir(context));

  const client = new FanqieClient({
    settings,
    cookie: () => cookieStore.get(),
    browserSearch: async (keyword, signal) => {
      if (!settings().searchViaBrowser) {
        return undefined;
      }
      try {
        return await searchWorker.search(keyword, signal);
      } catch (error) {
        logWarn(`浏览器代跑搜索不可用：${describeError(error)}`);
        return undefined;
      }
    },
  });

  const fanqie = new FanqieSource(client);
  const local = new LocalSource(vscode.Uri.joinPath(context.globalStorageUri, 'books'));
  const sources = new SourceRegistry(fanqie.id).register(fanqie).register(local);

  const accountBar = new AccountStatusBar();
  const accountDeps: AccountDeps = {
    cookieStore,
    profileDir: browserProfileDir(context),
    onStateChanged: (loggedIn) => accountBar.update(loggedIn),
  };

  // 面板在阅读过程中按需取下一章，因此先把 hooks 以可变对象注入，Reader 构造后回填
  const hooks: WebviewHooks = {
    loadChapter: async () => undefined,
    onVisibleChapter: () => undefined,
  };
  const webview = new WebviewReader({
    fontsDir: vscode.Uri.joinPath(context.globalStorageUri, 'fonts'),
    hooks,
  });
  const reader = new Reader({ sources, store, renderer: webview });
  hooks.loadChapter = (bookId, chapterId) => reader.loadChapterRender(bookId, chapterId);
  hooks.onVisibleChapter = (bookId, chapterId) => {
    void reader.trackVisibleChapter(bookId, chapterId);
  };
  const history = new HistoryTreeProvider(store, sources);
  const catalog = new CatalogTreeProvider(reader, store);
  const statusBar = new ReaderStatusBar(store);

  context.subscriptions.push(
    store,
    reader,
    webview,
    history,
    catalog,
    statusBar,
    accountBar,
    { dispose: () => searchWorker.close() },
    vscode.window.registerTreeDataProvider('readerBuddy.history', history),
    vscode.window.registerTreeDataProvider('readerBuddy.catalog', catalog),
    store.onDidChange(() => statusBar.refresh()),
    reader.onDidChangeState(() => statusBar.refresh()),
  );

  statusBar.refresh();
  void syncLoginState(accountDeps);

  registerCommand(context, 'reader.search', () => searchNovels(fanqie, reader));
  registerCommand(context, 'reader.browse', () => browseLibrary(fanqie, reader));
  registerCommand(context, 'reader.openById', () => openBookFromInput(fanqie, reader));
  registerCommand(context, 'reader.importLocal', () => importLocalBooks(local, reader));
  registerCommand(context, 'reader.resume', () => reader.resumeReading());
  registerCommand(context, 'reader.openHistory', (bookId: string, chapterId: string) =>
    reader.openChapter(bookId, chapterId),
  );
  registerCommand(context, 'reader.removeHistory', (target: string | vscode.TreeItem) =>
    removeHistoryEntry(store, target),
  );
  registerCommand(context, 'reader.openChapterByRef', (reference: ChapterRef) =>
    reader.openChapter(reference.bookId, reference.chapterId),
  );
  registerCommand(context, 'reader.openCatalog', () => reader.openCatalog());
  registerCommand(context, 'reader.refreshCatalog', async () => {
    catalog.reset();
    await reader.refreshCatalog();
  });
  registerCommand(context, 'reader.nextChapter', () => reader.nextChapter());
  registerCommand(context, 'reader.prevChapter', () => reader.prevChapter());
  registerCommand(context, 'reader.reloadChapter', () => reader.reloadCurrentChapter());
  registerCommand(context, 'reader.login', () => login(accountDeps));
  registerCommand(context, 'reader.account', () => showAccountMenu(accountDeps));

  logInfo('ReaderBuddy 已激活');
}

export function deactivate(): void {
  // 所有资源都通过 context.subscriptions 释放
}

function registerCommand<TArgs extends unknown[]>(
  context: vscode.ExtensionContext,
  commandId: string,
  handler: (...args: TArgs) => Promise<unknown> | unknown,
): void {
  context.subscriptions.push(
    vscode.commands.registerCommand(commandId, async (...args: TArgs) => {
      try {
        await handler(...args);
      } catch (error) {
        reportError(commandId, error);
      }
    }),
  );
}

/** 浏览器登录使用独立的用户数据目录，保留后可免重复登录。 */
function browserProfileDir(context: vscode.ExtensionContext): string {
  return path.join(context.globalStorageUri.fsPath, 'browser-profile');
}

/** 代跑搜索用单独目录，避免与登录窗口争抢同一个浏览器实例。 */
function searchProfileDir(context: vscode.ExtensionContext): string {
  return path.join(context.globalStorageUri.fsPath, 'browser-profile-search');
}
