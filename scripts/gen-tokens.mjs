#!/usr/bin/env node
/**
 * 从令牌真源生成 `design-system/` 下的评审副本。
 *
 * 为什么要有这一步：评审基线（design-system/）与产品真源（src/im/tokens.json）
 * 如果靠人手抄，迟早会漂——评审稿说主色是深靛，代码里却还是自动生成的深绿。
 * 所以副本一律由本脚本生成，不手写；`tests/theme.test.ts` 会校验副本与真源一致。
 *
 * 用法：
 *   node scripts/gen-tokens.mjs
 *
 * 产出：
 *   design-system/default/tokens.json  真源的逐字副本（机器可读）
 *   design-system/default/tokens.css   CSS 自定义属性写法（服务端日志页用）
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, '..');

const sourcePath = join(projectRoot, 'src', 'im', 'tokens.json');
const outputDir = join(projectRoot, 'design-system', 'default');

const tokens = JSON.parse(readFileSync(sourcePath, 'utf-8'));

/** px → rem，基准 16px（与 src/im/theme.ts 的 toRem 同规则）。 */
function rem(px) {
  return `${Number((px / 16).toFixed(4))}rem`;
}

/** CSS 自定义属性名映射。命名沿用 uis/UI_BASELINE.md 的示例名。 */
function buildCss() {
  const lines = [];
  lines.push('/* 设计令牌 —— 由 scripts/gen-tokens.mjs 从 src/im/tokens.json 生成，请勿手改。 */');
  lines.push('/* 真源：src/im/tokens.json；唯一出口：src/im/theme.ts。 */');
  lines.push('');
  lines.push(':root {');
  lines.push('  /* 中性层 */');
  for (const [key, value] of Object.entries(tokens.color)) {
    lines.push(`  --color-${kebab(key)}: ${value};`);
  }
  lines.push('');
  lines.push('  /* 字体 */');
  lines.push(`  --font-sans: ${tokens.fontFamily.sans};`);
  lines.push(`  --font-mono: ${tokens.fontFamily.mono};`);
  for (const [key, value] of Object.entries(tokens.fontSize)) {
    lines.push(`  --text-${key}: ${value}px;`);
  }
  for (const [key, value] of Object.entries(tokens.fontSize)) {
    lines.push(`  --text-${key}-rem: ${rem(value)};`);
  }
  for (const [key, value] of Object.entries(tokens.fontWeight)) {
    lines.push(`  --font-weight-${key}: ${value};`);
  }
  for (const [key, value] of Object.entries(tokens.lineHeight)) {
    lines.push(`  --line-height-${key}: ${value};`);
  }
  lines.push('');
  lines.push('  /* 间距栅格（4 基数，8 主格） */');
  for (const [key, value] of Object.entries(tokens.space)) {
    lines.push(`  --space-${key}: ${value}px;`);
  }
  lines.push('');
  lines.push('  /* 圆角与阴影（阴影只三级） */');
  for (const [key, value] of Object.entries(tokens.radius)) {
    lines.push(`  --radius-${key}: ${value}px;`);
  }
  for (const [key, value] of Object.entries(tokens.shadow)) {
    lines.push(`  --shadow-${key}: ${value};`);
  }
  lines.push('');
  lines.push('  /* 动效（四档 + 三种缓动） */');
  for (const key of ['dur1', 'dur2', 'dur3', 'dur4']) {
    lines.push(`  --dur-${key.slice(3)}: ${tokens.motion[key]}ms;`);
  }
  lines.push(`  --ease-in: ${tokens.motion.easeIn};`);
  lines.push(`  --ease-out: ${tokens.motion.easeOut};`);
  lines.push(`  --ease-in-out: ${tokens.motion.easeInOut};`);
  lines.push('');
  lines.push('  /* 图标与行高 */');
  for (const [key, value] of Object.entries(tokens.iconSize)) {
    lines.push(`  --icon-${key}: ${value}px;`);
  }
  for (const [key, value] of Object.entries(tokens.rowHeight)) {
    lines.push(`  --row-height-${key}: ${value}px;`);
  }
  lines.push('}');
  lines.push('');
  lines.push('/* 焦点可见：与主色不同档，满足 3:1 对比（WCAG 1.4.11） */');
  lines.push(':focus-visible {');
  lines.push('  outline: 2px solid var(--color-ring);');
  lines.push('  outline-offset: 2px;');
  lines.push('}');
  lines.push('');
  lines.push('/* 动效降级：IM 卡片本身零动效，服务端日志页在此统一降级 */');
  lines.push('@media (prefers-reduced-motion: reduce) {');
  lines.push('  *, *::before, *::after {');
  lines.push('    transition-duration: 0ms !important;');
  lines.push('    animation-duration: 0ms !important;');
  lines.push('  }');
  lines.push('}');
  lines.push('');
  return lines.join('\n');
}

function kebab(key) {
  return key.replace(/([A-Z])/gu, '-$1').toLowerCase();
}

mkdirSync(outputDir, { recursive: true });
writeFileSync(join(outputDir, 'tokens.json'), `${JSON.stringify(tokens, null, 2)}\n`, 'utf-8');
writeFileSync(join(outputDir, 'tokens.css'), buildCss(), 'utf-8');

console.log(`生成完成：${join(outputDir, 'tokens.json')}`);
console.log(`生成完成：${join(outputDir, 'tokens.css')}`);
