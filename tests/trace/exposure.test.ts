/**
 * 任务 25：R3 同批暴露面聚合与去重。
 */

import { describe, expect, it } from 'vitest';

import { aggregateExposure, summarizeBatchExposure, type ExposureIssue } from '../../src/trace/exposure.js';

function issue(lotNo: string, orNo: string, lineNo: number): ExposureIssue {
  return { lotNo, orNo, sourceFile: '<LEDGER>', lineNo };
}

describe('R3 同批暴露面聚合与去重', () => {
  it('单批多台：按归一化 lot_no 分组，异写批号收敛到同一组', () => {
    const rows = [
      issue('B20240301-001', '<OR-1>', 2),
      issue('B20240301-002', '<OR-2>', 3),
      issue('B20240301-001', '<OR-3>', 4),
      issue('B240302-009', '<OR-4>', 5),
    ];
    const result = aggregateExposure(rows);
    expect(result.groups.length).toBe(3);
    expect(result.rejected).toEqual([]);
    const target = result.groups.find((g) => g.lotNo === 'B-20240301-001');
    expect(target?.orNos).toEqual(['<OR-1>', '<OR-3>']);
    expect(target?.distinctOrCount).toBe(2);
    expect(summarizeBatchExposure(rows, 'b20240301-001', '<OR-1>')?.otherOrNos).toEqual(['<OR-3>']);
  });

  it('同批同台重复领用：台次只计一次，但多条领用证据逐条保留', () => {
    const rows = [
      issue('B20240301-001', '<OR-1>', 2),
      issue('B 20240301 001', '<OR-1>', 3),
      issue('B20240301-001', '<OR-2>', 4),
      issue('B20240301-001', '<OR-1>', 5),
    ];
    const result = aggregateExposure(rows);
    expect(result.groups.length).toBe(1);
    const group = result.groups[0] as (typeof result.groups)[number];
    expect(group.distinctOrCount).toBe(2);
    expect(group.orNos).toEqual(['<OR-1>', '<OR-2>']);
    expect(group.issueCount).toBe(4);
    expect(group.evidence.map((e) => e.lineNo)).toEqual([2, 3, 4, 5]);
    expect(group.truncated).toBe(false);
  });

  it('超阈值截断：只聚合前 N 条并标已截断，给出被截断条数，不静默丢', () => {
    const rows = Array.from({ length: 8 }, (_, i) => issue('B20240301-001', `<OR-${i}>`, i + 2));
    const result = aggregateExposure(rows, { maxIssuesPerLot: 3 });
    const group = result.groups[0] as (typeof result.groups)[number];
    expect(group.distinctOrCount).toBe(3);
    expect(group.orNos).toEqual(['<OR-0>', '<OR-1>', '<OR-2>']);
    expect(group.evidence.length).toBe(3);
    expect(group.issueCount).toBe(8);
    expect(group.truncated).toBe(true);
    expect(group.truncatedCount).toBe(5);
    expect(group.threshold).toBe(3);
  });

  it('非法批号落 rejected，不并入任何暴露面', () => {
    const rows = [issue('NOT-A-LOT', '<OR-1>', 2), issue('B20240301-001', '<OR-2>', 3)];
    const result = aggregateExposure(rows);
    expect(result.groups.length).toBe(1);
    expect(result.rejected.length).toBe(1);
    expect(result.rejected[0]?.code).toContain('INVALID_LOT_NO');
  });
});
