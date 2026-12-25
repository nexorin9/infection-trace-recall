#!/usr/bin/env node
/**
 * 任务 32：卡片层令牌一致性审计。
 *
 * 扫描 src/im/*.ts 与 src/trace/render.ts：
 * - 裸色值（#RGB / #RRGGBB / rgb(...) / hsl(...)）只允许在令牌真源 src/im/tokens.json；
 * - 裸字号 / 裸间距（fontSize: 14 / padding: 8px 等）不允许出现在卡片层源码；
 * - emoji 不得充当图标。
 * 出现任一违规即非零退出并点名文件与行号。
 */

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIRS = [join(ROOT, 'src', 'im'), join(ROOT, 'src', 'trace')];
const FILES = [join(ROOT, 'src', 'trace', 'render.ts')];

const BARE_COLOR = /#[0-9a-fA-F]{3,8}\b|\b(?:rgb|rgba|hsl|hsla)\s*\(/u;
const BARE_FONT_SIZE = /\b(?:fontSize|font_size)\s*[:=]\s*\d+(?:\.\d+)?\s*(?:px|rem)?/u;
const BARE_SPACE = /\b(?:padding|margin|gap)\s*[:=]\s*\d+(?:\.\d+)?\s*px/u;
const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

function collectFiles() {
  const out = [...FILES];
  for (const dir of DIRS) {
    for (const name of readdirSync(dir)) {
      if (name.endsWith('.ts') && !name.endsWith('.test.ts')) {
        out.push(join(dir, name));
      }
    }
  }
  return out;
}

function audit() {
  const violations = [];
  for (const file of collectFiles()) {
    const lines = readFileSync(file, 'utf8').split(/\r?\n/u);
    lines.forEach((line, index) => {
      const lineNo = index + 1;
      if (BARE_COLOR.test(line)) {
        violations.push(`${file}:${lineNo} 裸色值`);
      }
      if (BARE_FONT_SIZE.test(line)) {
        violations.push(`${file}:${lineNo} 裸字号`);
      }
      if (BARE_SPACE.test(line)) {
        violations.push(`${file}:${lineNo} 裸间距`);
      }
      if (EMOJI.test(line) && !line.includes('NODE_GLYPHS') && !line.includes('①')) {
        violations.push(`${file}:${lineNo} emoji 图标`);
      }
    });
  }
  return violations;
}

const violations = audit();
if (violations.length > 0) {
  console.error(`TOKEN_AUDIT_FAILED (${violations.length}):\n${violations.join('\n')}`);
  process.exitCode = 1;
} else {
  console.log('TOKEN_AUDIT_OK: 0 violations (bare color / bare font-size / bare space / emoji icon)');
}
