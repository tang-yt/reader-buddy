#!/usr/bin/env bash
# 安装仓库内自带的 vsix 到本机已安装的 VS Code 系编辑器。
# 用法：./scripts/install.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VSIX="$ROOT/releases/reader-buddy.vsix"

if [ ! -f "$VSIX" ]; then
  echo "找不到安装包：$VSIX" >&2
  echo "维护者请先执行 ./scripts/build-vsix.sh，使用者请 git pull 拉取最新版本。" >&2
  exit 1
fi

VERSION="$(node -e "process.stdout.write(require('$ROOT/package.json').version)" 2>/dev/null || echo '未知')"

# 常见 VS Code 系编辑器的命令行入口
CANDIDATES=(
  "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"
  "/Applications/CodeBuddy CN.app/Contents/Resources/app/bin/code"
  "/Applications/Cursor.app/Contents/Resources/app/bin/cursor"
  "/usr/bin/code"
  "/usr/share/code/bin/code"
)

describe() {
  case "$1" in
    *"Visual Studio Code.app"*) echo "VS Code" ;;
    *"CodeBuddy CN.app"*) echo "CodeBuddy CN" ;;
    *"Cursor.app"*) echo "Cursor" ;;
    *) echo "$1" ;;
  esac
}

TARGETS=()
for cli in "${CANDIDATES[@]}"; do
  [ -x "$cli" ] && TARGETS+=("$cli")
done
# 兜底：PATH 里的 code
if [ ${#TARGETS[@]} -eq 0 ] && command -v code >/dev/null 2>&1; then
  TARGETS+=("$(command -v code)")
fi

if [ ${#TARGETS[@]} -eq 0 ]; then
  echo "没有找到 VS Code / CodeBuddy CN / Cursor 的命令行入口。" >&2
  echo "可以手动安装：编辑器里 扩展面板 → ... → Install from VSIX，选择：" >&2
  echo "  $VSIX" >&2
  exit 1
fi

echo "ReaderBuddy $VERSION"
for cli in "${TARGETS[@]}"; do
  echo "  → $(describe "$cli")"
  if ! output="$("$cli" --install-extension "$VSIX" --force 2>&1)"; then
    echo "    安装失败：" >&2
    echo "$output" >&2
    exit 1
  fi
done

echo
echo "安装完成。请执行 Developer: Reload Window（Cmd+Shift+P）后生效。"
