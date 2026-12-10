# ReaderBuddy

在 VS Code 里读小说：**多书源**、阅读历史续读、章节目录与进度。目前内置两个书源：**番茄小说**（网页端）和**本地 txt**。

## 功能

- **阅读历史**：打开过的书自动进历史，显示书名 + 书源 + 读到第几章，点一下回到那一章；行内按钮可从历史移除。
- **多书源**：书源是可插拔的（`src/sources/`），新增站点只需实现 `BookSource` 接口并注册，阅读/历史/目录/进度逻辑不用改。
- **番茄小说**：搜索、书库浏览、按链接 / ID 打开、登录（状态栏显示「已登录 / 未登录」），正文用站点字体渲染。
- **本地 txt**：`导入本地 txt` 选文件即导入，按「第X章」切章，落盘到 globalStorage，之后完全离线阅读。
- **目录**：侧边栏目录视图 + `查看目录`（QuickPick 可筛选，默认选中当前章）。
- **翻章**：`Ctrl+Alt+]` / `Ctrl+Alt+[`，面板底部按钮，也支持 `←` `→`。

## 使用

1. `Ctrl+Shift+P` → `ReaderBuddy: 搜索书籍`，或
2. `ReaderBuddy: 导入本地 txt` 读自己的文件
3. 之后从侧边栏「历史」点书名继续。

## 快捷键

| 操作 | 快捷键 |
|---|---|
| 下一章 | `Ctrl+Alt+]` |
| 上一章 | `Ctrl+Alt+[` |
| 查看目录 | `Ctrl+Alt+C` |
| 重新加载当前章节 | `Ctrl+Alt+R` |

## 书源

| 书源 | 搜索 | 书库 | 登录 | 备注 |
|---|---|---|---|---|
| 番茄小说 | ✅ | ✅ | ✅ | 正文用站点字体渲染；锁定章节只有试读 |
| 本地文件 | — | — | — | txt（UTF-8），按「第X章」自动切章 |

### 书源接口

```ts
interface BookSource {
  id: string;
  label: string;
  capabilities: { search: boolean; browse: boolean; login: boolean; locked: boolean };
  search?(keyword, signal): Promise<Book[]>;
  browse?(query, signal): Promise<Book[]>;
  detail(bookId, signal): Promise<Book>;
  directory(bookId, signal): Promise<Chapter[]>;
  render(bookId, chapter, signal): Promise<ChapterRender>;
}
```

`ChapterRender` 支持两种形态：`html`（站点原样段落）或 `text`（纯文本，渲染层自动包段落）；含私有区字符的源另外提供 `font`。

> 说明：只接入**正版或公版**内容源。盗版镜像站（笔趣阁系）不接。

## 番茄小说说明

- 网页端正文有**字体混淆**（约 30%~52% 字符是 Unicode 私有区码位），必须用番茄下发的 web 字体才能显示 —— 本扩展会下载该字体到 `globalStorage/fonts` 并本地渲染。代价：面板里的文字不可复制/搜索。
- 后续章节需要 SVIP，服务端**只下发试读片段**（实测第 41 章仅 162 字）。遇到时面板顶部会给出「试读片段」提示和「在浏览器打开本章」按钮。
- 搜索接口需要 `a_bogus` 签名，首次搜索会临时拉起一个屏幕外的本机浏览器代跑（约 10 秒，之后同会话约 1 秒）。

## 配置

| 配置 | 默认值 | 说明 |
| --- | --- | --- |
| `readerBuddy.searchViaBrowser` | true | 搜索用本机浏览器代跑（需 Chrome / Edge / Chromium） |
| `readerBuddy.requestTimeoutMs` | 10000 | 单次请求超时 |
| `readerBuddy.maxRetries` | 2 | 重试次数 |
| `readerBuddy.minRequestIntervalMs` | 300 | 请求最小间隔 |
| `readerBuddy.userAgent` | Chrome UA | 请求 UA |

## 从旧版本升级

0.3.0 起扩展改名为 ReaderBuddy（扩展 ID 从 `toniotang.fanqie-reader` 变为 `toniotang.reader-buddy`）。

**旧历史不会自动迁移**：VS Code 的 globalState 按扩展 ID 隔离，换 ID 后新扩展读不到旧记录（旧数据仍留在 `state.vscdb` 里，没有丢）。重新打开一次书即可重建历史；需要原样搬过来的话要离线改数据库（需先退出 IDE）。登录 Cookie 同理，重新登录一次即可。

同一个扩展内部的数据键（`fanqie.*` → `readerBuddy.*`）有自动迁移逻辑，仅在 ID 不变（原地升级）时生效。

## 开发

```bash
npm install
npm run typecheck   # 类型检查
npm run compile     # 打包到 dist/extension.js
npm run package     # 生产构建
```

`F5` 启动扩展开发宿主，`vsce package` 打包 `.vsix`。
