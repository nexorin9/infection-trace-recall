/**
 * 任务 20：R7 基数歧义拒判（一台多批 / 一批多台 / 恰好唯一）。
 */

import { describe, expect, it } from 'vitest';

import { evaluateAmbiguity } from '../../src/trace/ambiguity.js';
import { makeTripleKey, type CardinalityCandidate } from '../../src/keys/triple-key.js';

const key = (lot: string, sterilizer = 'SSD-A01', date = '2024-03-01') =>
  makeTripleKey({ lotNo: lot, sterilizerId: sterilizer, sterilizeDate: date }).key!;

describe('R7 拒判', () => {
  it('一台多批：判定为空、候选非空且各带锚点', () => {
    const candidates: CardinalityCandidate[] = [
      { key: key('B20240301-001'), orNo: '<OR-1>', sourceFile: 'ledger.csv', lineNo: 7 },
      { key: key('B20240301-002'), orNo: '<OR-1>', sourceFile: 'ledger.csv', lineNo: 8 },
    ];
    const result = evaluateAmbiguity(candidates, { orNo: '<OR-1>', key: key('B20240301-001') });
    expect(result.decision).toBe('reject');
    expect(result.reasonCode).toBe('CARDINALITY_ONE_OR_MANY_LOTS');
    expect(result.verdicts).toEqual([]);
    expect(result.candidates.length).toBe(2);
    for (const candidate of result.candidates) {
      expect(candidate.sourceFile).toBe('ledger.csv');
      expect(candidate.lineNo).toBeGreaterThan(0);
      expect(candidate.keyText).toContain('SSD-A01');
    }
  });

  it('一批多台：判定为空、候选非空', () => {
    const candidates: CardinalityCandidate[] = [
      { key: key('B20240301-001'), orNo: '<OR-1>', sourceFile: 'ledger.csv', lineNo: 7 },
      { key: key('B20240301-001'), orNo: '<OR-2>', sourceFile: 'ledger.csv', lineNo: 9 },
    ];
    const result = evaluateAmbiguity(candidates, { orNo: '<OR-1>', key: key('B20240301-001') });
    expect(result.decision).toBe('reject');
    expect(result.reasonCode).toBe('CARDINALITY_ONE_LOT_MANY_OR');
    expect(result.verdicts).toEqual([]);
    expect(result.candidates.length).toBe(2);
  });

  it('恰好唯一：可判定，候选为空', () => {
    const candidates: CardinalityCandidate[] = [
      { key: key('B20240301-001'), orNo: '<OR-1>', sourceFile: 'ledger.csv', lineNo: 7 },
    ];
    const result = evaluateAmbiguity(candidates, { orNo: '<OR-1>', key: key('B20240301-001') });
    expect(result.decision).toBe('decidable');
    expect(result.verdicts).toEqual(['linked']);
    expect(result.candidates).toEqual([]);
  });
});
