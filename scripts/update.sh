#!/usr/bin/env bash
# 拉取最新代码并安装仓库内的 vsix。
# 用法：./scripts/update.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

BEFORE="$(node -e "process.stdout.write(require('./package.json').version)" 2>/dev/null || echo '未知')"
echo "当前版本：$BEFORE"
echo "正在拉取最新代码…"
git pull --ff-only

AFTER="$(node -e "process.stdout.write(require('./package.json').version)" 2>/dev/null || echo '未知')"
if [ "$BEFORE" = "$AFTER" ]; then
  echo "代码已是最新（$AFTER），仍重新安装一次以确保一致。"
else
  echo "版本更新：$BEFORE → $AFTER"
fi

echo
"$ROOT/scripts/install.sh"
