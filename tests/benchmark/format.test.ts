/**
 * 任务 48：benchmark 报告格式自检（避免只写形容词）。
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const BENCH_MD = resolve(ROOT, 'reports/benchmark.md');
const BENCH_JSON = resolve(ROOT, 'reports/benchmark.json');
const GOLD_MD = resolve(ROOT, 'reports/gold-matrix.md');
const GOLD_JSON = resolve(ROOT, 'reports/gold-matrix.json');

describe('benchmark 报告字段自检', () => {
  it('benchmark.md 含人工基线 P50、产品 P50、加速比与锚点覆盖数字', () => {
    const text = readFileSync(BENCH_MD, 'utf8');
    expect(text).toContain('人工基线 P50');
    expect(text).toContain('产品 P50');
    expect(text).toContain('产品 P95');
    expect(text).toContain('加速比（P50）');
    expect(text).toContain('720 秒/例');
    expect(text).toContain('120 分钟（2 小时）');
    expect(text).toMatch(/产品 10 例合计 \| [0-9.]+ 毫秒/u);
    expect(text).toMatch(/加速比（P50） \| [0-9]+×/u);
    expect(text).toContain('每条结论带原文锚点 | 10/10');
    expect(text).toContain('非现场秒表实测');
    const data = JSON.parse(readFileSync(BENCH_JSON, 'utf8')) as {
      product: { p50Ms: number; p95Ms: number; tenCasesMedianMs: number; speedupP50: number; anchorCoverage: string };
      rows: unknown[];
    };
    expect(data.rows).toHaveLength(10);
    expect(data.product.p50Ms).toBeGreaterThan(0);
    expect(data.product.tenCasesMedianMs).toBeLessThanOrEqual(30_000);
    expect(data.product.speedupP50).toBeGreaterThan(1000);
    expect(data.product.anchorCoverage).toBe('10/10');
  });

  it('金标准混淆矩阵三数齐全且回归全绿', () => {
    const md = readFileSync(GOLD_MD, 'utf8');
    const json = JSON.parse(readFileSync(GOLD_JSON, 'utf8')) as {
      passed: boolean;
      metrics: { precision: number; recall: number; rejectRate: number; misclassifications: unknown[] };
    };
    expect(json.passed).toBe(true);
    expect(json.metrics.precision).toBeGreaterThanOrEqual(0.9);
    expect(json.metrics.recall).toBeGreaterThanOrEqual(0.85);
    expect(json.metrics.rejectRate).toBeGreaterThanOrEqual(0.1);
    expect(json.metrics.rejectRate).toBeLessThanOrEqual(0.35);
    expect(json.metrics.misclassifications).toHaveLength(0);
    expect(md).toContain('| precision | 1.0000 |');
    expect(md).toContain('| recall | 1.0000 |');
    expect(md).toContain('| 拒判率 | 0.1714（12/70） |');
    expect(readFileSync(BENCH_MD, 'utf8')).toContain('precision=1.0000');
  });
});
