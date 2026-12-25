#!/usr/bin/env bash
# 可重复验证脚本：安装 → 构建 → 全量测试 → 主路径产出 → 金标准回归
# 在干净检出状态下执行：bash scripts/verify.sh
set -euo pipefail

cd "$(dirname "$0")/.."

echo "==> 1/5 安装依赖"
npm ci --no-audit --no-fund

echo "==> 2/5 构建"
npm run build

echo "==> 3/5 全量测试"
npx vitest run --no-file-parallelism

echo "==> 4/5 主路径产出"
node dist/cli.js trace --drop-dir tests/fixtures/cssd --out out/verdicts.csv
test -s out/verdicts.csv
grep -q 'ROW_TRUNCATED' out/verdicts.csv

echo "==> 5/5 金标准全量回归"
node scripts/gold-report.ts

echo "VERIFY_OK"
