/**
 * 任务 6：批次三元键相等性与日期输入形态测试。
 */

import { describe, expect, it } from 'vitest';

import {
  checkCardinality,
  makeTripleKey,
  tripleKeyEquals,
  tripleKeyString,
  type CardinalityCandidate,
} from '../../src/keys/triple-key.js';

describe('批次三元键：相等性与日期输入形态', () => {
  it('同批同炉同日 → 相等（含日期三种输入形态：Excel 序列号 / 文本 / ISO）', () => {
    const iso = makeTripleKey({ lotNo: 'B20240301-1', sterilizerId: 'SSD-A01', sterilizeDate: '2024-03-01' });
    const text = makeTripleKey({ lotNo: 'B-2024-03-01-001', sterilizerId: ' ssd-a01 ', sterilizeDate: '2024年3月1日' });
    const excel = makeTripleKey({ lotNo: 'B20240301001', sterilizerId: 'SSD-A01', sterilizeDate: '45352' });
    expect(iso.key).toBeDefined();
    expect(text.key).toBeDefined();
    expect(excel.key).toBeDefined();
    expect(tripleKeyEquals(iso.key as NonNullable<typeof iso.key>, text.key as NonNullable<typeof text.key>)).toBe(true);
    expect(tripleKeyEquals(iso.key as NonNullable<typeof iso.key>, excel.key as NonNullable<typeof excel.key>)).toBe(true);
  });

  it('同批不同炉 → 不相等（换炉不换号不得并批）', () => {
    const a = makeTripleKey({ lotNo: 'B20240301-001', sterilizerId: 'SSD-A01', sterilizeDate: '2024-03-01' });
    const b = makeTripleKey({ lotNo: 'B20240301-001', sterilizerId: 'SSD-A02', sterilizeDate: '2024-03-01' });
    expect(tripleKeyEquals(a.key!, b.key!)).toBe(false);
    expect(tripleKeyString(a.key!)).not.toBe(tripleKeyString(b.key!));
  });

  it('同炉不同批 → 不相等', () => {
    const a = makeTripleKey({ lotNo: 'B20240301-001', sterilizerId: 'SSD-A01', sterilizeDate: '2024-03-01' });
    const b = makeTripleKey({ lotNo: 'B20240301-002', sterilizerId: 'SSD-A01', sterilizeDate: '2024-03-01' });
    expect(tripleKeyEquals(a.key!, b.key!)).toBe(false);
  });

  it('缺分量时 key 为空并点名缺哪一项', () => {
    const r = makeTripleKey({ lotNo: 'B20240301-001', sterilizeDate: '2024-03-01' });
    expect(r.key).toBeUndefined();
    expect(r.missing).toEqual(['sterilizer_id']);
  });
});

describe('三元键基数检查', () => {
  const k1 = makeTripleKey({ lotNo: 'B20240301-001', sterilizerId: 'SSD-A01', sterilizeDate: '2024-03-01' }).key!;
  const k2 = makeTripleKey({ lotNo: 'B20240301-002', sterilizerId: 'SSD-A01', sterilizeDate: '2024-03-01' }).key!;

  it('恰好唯一 → unique', () => {
    const candidates: CardinalityCandidate[] = [{ key: k1, orNo: '<OR-1>', sourceFile: 'ledger.csv', lineNo: 7 }];
    expect(checkCardinality(candidates, { orNo: '<OR-1>', key: k1 }).verdict).toBe('unique');
  });

  it('一台多批 → ambiguous 并列出两条带锚点的候选', () => {
    const candidates: CardinalityCandidate[] = [
      { key: k1, orNo: '<OR-1>', sourceFile: 'ledger.csv', lineNo: 7 },
      { key: k2, orNo: '<OR-1>', sourceFile: 'ledger.csv', lineNo: 8 },
    ];
    const r = checkCardinality(candidates, { orNo: '<OR-1>', key: k1 });
    expect(r.verdict).toBe('ambiguous');
    expect(r.reasonCode).toBe('CARDINALITY_ONE_OR_MANY_LOTS');
    expect(r.candidates.length).toBe(2);
    expect(r.candidates.every((c) => c.lineNo !== undefined && c.sourceFile !== undefined)).toBe(true);
  });

  it('一批多台 → ambiguous（候选是多个台次）', () => {
    const candidates: CardinalityCandidate[] = [
      { key: k1, orNo: '<OR-1>', sourceFile: 'ledger.csv', lineNo: 7 },
      { key: k1, orNo: '<OR-2>', sourceFile: 'ledger.csv', lineNo: 9 },
    ];
    const r = checkCardinality(candidates, { orNo: '<OR-1>', key: k1 });
    expect(r.verdict).toBe('ambiguous');
    expect(r.reasonCode).toBe('CARDINALITY_ONE_LOT_MANY_OR');
    expect(r.candidates.length).toBe(2);
  });
});
