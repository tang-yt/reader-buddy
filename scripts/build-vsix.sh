#!/usr/bin/env bash
# 维护者用：构建扩展并把 vsix 覆盖到 releases/reader-buddy.vsix。
# 用法：./scripts/build-vsix.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

[ -d node_modules ] || npm install

npm run typecheck
npm run package
npx --yes @vscode/vsce package --no-dependencies --skip-license --allow-missing-repository

VERSION="$(node -e "process.stdout.write(require('./package.json').version)")"
mkdir -p releases
cp "reader-buddy-$VERSION.vsix" releases/reader-buddy.vsix
rm -f "reader-buddy-$VERSION.vsix"

echo
echo "已更新 releases/reader-buddy.vsix（${VERSION}）"
echo "提交并推送后，其他人执行 ./scripts/update.sh 即可拿到。"
