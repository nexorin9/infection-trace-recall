/**
 * 任务 6：基数超限必须落入歧义候选集，绝不产出判定结果。
 */

import { describe, expect, it } from 'vitest';

import { checkCardinality, makeTripleKey, type CardinalityCandidate } from '../../src/keys/triple-key.js';

const key = (lot: string, sterilizer = 'SSD-A01', date = '2024-03-01') =>
  makeTripleKey({ lotNo: lot, sterilizerId: sterilizer, sterilizeDate: date }).key!;

describe('基数歧义候选', () => {
  it('一台多批：判定集为空，候选集非空', () => {
    const candidates: CardinalityCandidate[] = [
      { key: key('B20240301-001'), orNo: '<OR-A>', sourceFile: 'a.csv', lineNo: 3 },
      { key: key('B20240301-002'), orNo: '<OR-A>', sourceFile: 'a.csv', lineNo: 4 },
    ];
    const result = checkCardinality(candidates, { orNo: '<OR-A>', key: key('B20240301-001') });
    const verdicts = result.verdict === 'ambiguous' ? [] : ['linked'];
    expect(verdicts).toEqual([]);
    expect(result.candidates.length).toBe(2);
    expect(result.reasonCode).toContain('ONE_OR_MANY_LOTS');
  });

  it('一批多台：判定集为空，候选集非空', () => {
    const candidates: CardinalityCandidate[] = [
      { key: key('B20240301-001'), orNo: '<OR-A>', sourceFile: 'a.csv', lineNo: 3 },
      { key: key('B20240301-001'), orNo: '<OR-B>', sourceFile: 'a.csv', lineNo: 5 },
    ];
    const result = checkCardinality(candidates, { orNo: '<OR-A>', key: key('B20240301-001') });
    const verdicts = result.verdict === 'ambiguous' ? [] : ['linked'];
    expect(verdicts).toEqual([]);
    expect(result.candidates.length).toBe(2);
    expect(result.reasonCode).toContain('ONE_LOT_MANY_OR');
  });

  it('重复领用同批同台（同三元键）不算歧义，可判唯一', () => {
    const candidates: CardinalityCandidate[] = [
      { key: key('B20240301-1'), orNo: '<OR-A>', sourceFile: 'a.csv', lineNo: 3 },
      { key: key('B20240301-001'), orNo: '<OR-A>', sourceFile: 'a.csv', lineNo: 4 },
    ];
    const result = checkCardinality(candidates, { orNo: '<OR-A>', key: key('B20240301-001') });
    expect(result.verdict).toBe('unique');
    expect(result.candidates).toEqual([]);
  });
});
