/**
 * 任务 27：判定内核 v1 + 金标准对拍混淆矩阵回归测试。
 */

import { existsSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { normalizeLotNo } from '../../src/keys/normalize.js';
import { checkThresholds, KERNEL_VERSION, THRESHOLDS } from '../../src/trace/kernel.js';
import { runGoldComparison } from '../../scripts/gold-report.js';

describe('判定内核 v1 × 金标准 70 例', () => {
  it('对拍脚本可调用，输出 precision / recall / 拒判率三数且门槛达标', async () => {
    const report = await runGoldComparison();
    expect(report.goldVersion).toBe('gold-70-v1');
    expect(report.kernelVersion).toBe(KERNEL_VERSION);
    expect(report.generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/u);
    expect(report.metrics.total).toBe(70);
    expect(report.metrics.precision).toBeGreaterThanOrEqual(THRESHOLDS.precisionMin);
    expect(report.metrics.recall).toBeGreaterThanOrEqual(THRESHOLDS.recallMin);
    expect(report.metrics.rejectRate).toBeGreaterThanOrEqual(THRESHOLDS.rejectRateMin);
    expect(report.metrics.rejectRate).toBeLessThanOrEqual(THRESHOLDS.rejectRateMax);
    expect(report.passed, report.failures.join('; ')).toBe(true);
    expect(report.metrics.misclassifications).toEqual([]);
    expect(existsSync(report.jsonPath)).toBe(true);
    expect(existsSync(report.mdPath)).toBe(true);
    const json = JSON.parse(readFileSync(report.jsonPath, 'utf8')) as {
      goldVersion: string;
      generatedAt: string;
      metrics: { precision: number; recall: number; rejectRate: number };
      perCase: unknown[];
    };
    expect(json.goldVersion).toBe('gold-70-v1');
    expect(json.perCase.length).toBe(70);
    expect(json.metrics.precision).toBe(report.metrics.precision);
    expect(json.metrics.recall).toBe(report.metrics.recall);
    expect(json.metrics.rejectRate).toBe(report.metrics.rejectRate);
    expect(readFileSync(report.mdPath, 'utf8')).toContain('逐条误判清单');
  });

  it('门槛不达标时逐类点名 precision / recall / 拒判率', () => {
    const check = checkThresholds({
      total: 70,
      tp: 20,
      fp: 10,
      fn: 10,
      tn: 30,
      precision: 20 / 30,
      recall: 20 / 30,
      rejectRate: 0.02,
      rejectCount: 1,
      misclassifications: [],
    });
    expect(check.passed).toBe(false);
    expect(check.failures.length).toBe(3);
    expect(check.failures.some((f) => f.startsWith('precision'))).toBe(true);
    expect(check.failures.some((f) => f.startsWith('recall'))).toBe(true);
    expect(check.failures.some((f) => f.startsWith('rejectRate'))).toBe(true);
  });

  it('前缀含数字 + 两位年份简写可收敛到同一三元键批号', () => {
    expect(normalizeLotNo('<LOT-P03-240302-002>').normalized).toBe('LOTP03-20240302-002');
    expect(normalizeLotNo('<LOT-P03-2024-03-02-002>').normalized).toBe('LOTP03-20240302-002');
  });
});
