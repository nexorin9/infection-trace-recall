/**
 * 任务 26：R5 漏报率自检与日报指标（WS/T 312—2023 §6.2.2）。
 */

import { describe, expect, it } from 'vitest';

import {
  computeDailyMissedReportMetrics,
  computeMissedReportRate,
  MISSED_REPORT_FORMULA,
} from '../../src/trace/missed-report-rate.js';

describe('R5 漏报率自检与日报指标', () => {
  it('漏报：实际发生 4 例、已报 1 例 → 漏报 3 例，漏报率 75.00%', () => {
    const metrics = computeMissedReportRate(
      ['<CASE-1>', '<CASE-2>', '<CASE-3>', '<CASE-4>'],
      ['<CASE-1>']
    );
    expect(metrics.formula).toBe(MISSED_REPORT_FORMULA);
    expect(metrics.computable).toBe(true);
    expect(metrics.actualCount).toBe(4);
    expect(metrics.reportedCount).toBe(1);
    expect(metrics.missedCount).toBe(3);
    expect(metrics.rate).toBe(0.75);
    expect(metrics.percent).toBe('75.00%');
    expect(metrics.missedCaseNos).toEqual(['<CASE-2>', '<CASE-3>', '<CASE-4>']);
  });

  it('零漏报：实际发生 3 例全部有回执 → 0.00%', () => {
    const metrics = computeMissedReportRate(
      ['<CASE-1>', '<CASE-2>', '<CASE-3>'],
      ['<CASE-1>', '<CASE-2>', '<CASE-3>']
    );
    expect(metrics.missedCount).toBe(0);
    expect(metrics.rate).toBe(0);
    expect(metrics.percent).toBe('0.00%');
  });

  it('分母为零：返回不可计算而非 0', () => {
    const metrics = computeMissedReportRate([], ['<CASE-9>']);
    expect(metrics.computable).toBe(false);
    expect(metrics.rate).toBeNull();
    expect(metrics.percent).toBe('不可计算');
    expect(metrics.reason).toContain('ZERO_DENOMINATOR');
  });

  it('部分上报：LIS 变更订阅 + 上报回执落库口径，无回执不算已报', () => {
    const metrics = computeDailyMissedReportMetrics({
      lisChanges: [
        { caseNo: '<CASE-1>', specimenNo: '<SPEC-1>', pathogen: '金黄色葡萄球菌', changedAt: '2026-12-24T08:00:00Z' },
        { caseNo: '<CASE-1>', specimenNo: '<SPEC-2>', pathogen: '金黄色葡萄球菌', changedAt: '2026-12-24T08:10:00Z' },
        { caseNo: '<CASE-2>', specimenNo: '<SPEC-3>', pathogen: '大肠埃希菌', changedAt: '2026-12-24T09:00:00Z' },
        { caseNo: '<CASE-3>', specimenNo: '<SPEC-4>', pathogen: '铜绿假单胞菌', changedAt: '2026-12-24T10:00:00Z' },
        { caseNo: '<CASE-4>', specimenNo: '<SPEC-5>', pathogen: '', changedAt: '2026-12-24T11:00:00Z' },
      ],
      reportReceipts: [
        { caseNo: '<CASE-1>', receiptNo: '<ACK-1>', reportedAt: '2026-12-24T12:00:00Z' },
        { caseNo: '<CASE-2>', receiptNo: '', reportedAt: '2026-12-24T12:10:00Z' },
      ],
    });
    expect(metrics.actualCount).toBe(3);
    expect(metrics.reportedCount).toBe(1);
    expect(metrics.missedCaseNos).toEqual(['<CASE-2>', '<CASE-3>']);
    expect(metrics.percent).toBe('66.67%');
  });
});
