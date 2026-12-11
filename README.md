# ReaderBuddy

在 VS Code 里读小说。支持番茄小说（网页端）和本地 txt 两种书源，自动记录读到哪一章。

## 安装

扩展没有发布到应用市场，仓库里带着打包好的 vsix（`releases/reader-buddy.vsix`）。

**方式一：一键脚本（推荐）**

```bash
# GitHub
git clone git@github.com:tang-yt/reader-buddy.git
# 或内网工蜂（内容一致）
# git clone git@git.woa.com:toniotang/reader-buddy.git

cd reader-buddy
./scripts/install.sh
```

脚本会自动找到本机的 VS Code / CodeBuddy CN / Cursor 并安装，最后提示重载。
（私有的内网仓库需要维护者把你加进成员；GitHub 仓库可直接 clone。）

**方式二：手动装 vsix**

命令：

```bash
"/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" \
  --install-extension releases/reader-buddy.vsix --force
```

或图形界面：扩展面板（`Cmd+Shift+X`）→ 右上 `...` → `Install from VSIX...` → 选 `releases/reader-buddy.vsix`。

**装完必须重载**：`Cmd+Shift+P` → `Developer: Reload Window`（扩展是进程内加载的，不重载还是旧代码）。

## 更新到最新版本

```bash
cd reader-buddy
./scripts/update.sh
```

会先 `git pull` 再重新安装 vsix，然后在编辑器里 `Developer: Reload Window` 即可。

## 使用

### 1. 打开面板

左侧活动栏点 **ReaderBuddy** 图标，出现「历史」和「目录」两个视图。首次是空的，视图里有快捷入口。

### 2. 找书

| 方式 | 操作 | 说明 |
| --- | --- | --- |
| 搜索 | `ReaderBuddy: 搜索书籍` | 输书名/作者；也可以直接粘贴书籍链接或 ID。首次搜索约 10 秒（需借本机浏览器签名），之后约 1 秒 |
| 浏览 | `ReaderBuddy: 浏览书库` | 选男频/女频，从列表挑 |
| 导入本地 | `ReaderBuddy: 导入本地 txt` | 选 `.txt` 文件，自动按「第X章」切章，之后完全离线 |

选中一本书后会自动打开第 1 章（有历史则回到上次那一章）。

### 3. 阅读

正文在 VS Code 的阅读面板里，跟随主题和编辑器字号。

**连续滚动**：往下滑到章节末尾，会自动把下一章接在后面，可以一直滑下去，不用点按钮、也不会跳回顶部。阅读进度跟着你滑到的章节走。

底部固定按钮条：

```
[上一章] [目录] [重新加载] [下一章]
```

- `上一章` / `下一章`：在已加载的章节之间滚动；没有更多时会继续加载，可以一直往下读
- `目录`：弹出可筛选的章节列表，默认选中当前章；跳到别的章节会从该章顶部开始
- 侧边栏「目录」视图实时高亮当前章节
- 页面上只保留最近 12 章，更早的会自动收起（阅读位置不会跳动），需要回头时用 `上一章` 或目录

### 4. 继续上次

- 侧边栏「历史」：每本书一行，显示读到第几章，**点一下直接回到那一章**
- 或者 `ReaderBuddy: 继续阅读`，直接回到最近读的那一章
- 行尾垃圾桶按钮：从历史移除（连带进度）

### 5. 登录（可选）

番茄的公开章节不需要登录。需要登录态时：

`ReaderBuddy: 登录`（或状态栏「番茄：未登录」）→ 扩展拉起一个独立配置的浏览器，你正常登录后**自动抓取 Cookie 并关闭浏览器**。

登录后状态栏和工具栏会变成「已登录」，点它可以重新登录或退出。Cookie 存在本机加密存储里。

## 快捷键

| 操作 | 快捷键 |
| --- | --- |
| 下一章 | `Ctrl+Alt+]` |
| 上一章 | `Ctrl+Alt+[` |
| 查看目录 | `Ctrl+Alt+C` |
| 重新加载当前章节 | `Ctrl+Alt+R` |

## 常见问题

**正文显示成方块 `□`**
番茄网页端有字体混淆，正文靠站点字体才能显示正常文字。扩展会自动下载并缓存字体到扩展目录的 `fonts/`，首次加载该章稍慢；若提示「正文字体加载失败」，检查网络后按 `Ctrl+Alt+R` 重试。

**顶部出现「试读片段」**
说明这章在网页端需要 SVIP，服务端只下发了前几百字（实测第 41 章仅 162 字），不是解析失败。完整内容需在番茄 APP 内阅读，面板上给了「在浏览器打开本章」按钮。

**搜不到书**
番茄搜索接口需要站点生成的签名，匿名直连一定返回空。扩展会自动用本机浏览器代跑，因此需要装 Chrome / Edge / Chromium；都没有时改用「浏览书库」或「按链接或 ID 打开」。

**本地 txt 导入后章节不对**
只支持 UTF-8 编码，章节标题需单独成行、形如「第12章 XXX」（不要以句号结尾）。识别不到标题时会整篇当一章。

## 维护者：发新版本

1. 改 `package.json` 的 `version`（比如 `0.3.1` → `0.3.2`）
2. 执行 `./scripts/build-vsix.sh`（类型检查 + 构建 + 覆盖 `releases/reader-buddy.vsix`）
3. 提交并推送

其他人执行 `./scripts/update.sh` 就能拿到新版本。

## 说明

- 只接入**正版或公版**内容源；盗版镜像站不接。
- 番茄接口来自网页端（非官方公开 API），路径可能随站点迭代变化。
- 仅供个人阅读，请遵守站点用户协议与内容版权要求。

## License

[MIT](./LICENSE)
