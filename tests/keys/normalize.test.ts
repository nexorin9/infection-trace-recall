/**
 * 任务 5：批次号归一化层验收测试。
 *
 * 七类异写必须收敛到同一键；归一化幂等；两个不同批号归一化后不得碰撞。
 */

import { describe, expect, it } from 'vitest';

import {
  DEFAULT_NORMALIZE_POLICY,
  normalizeLotNo,
  normalizePolicyName,
  NORMALIZE_POLICIES,
  resolveNormalizePolicy,
} from '../../src/keys/normalize.js';

describe('批次号归一化：七类异写收敛', () => {
  it('① 前导零：pad3 策略下 `B20240301-1`、`B20240301-01` 与 `B20240301-001` 收敛', () => {
    const a = normalizeLotNo('B20240301-1');
    const b = normalizeLotNo('B20240301-01');
    const c = normalizeLotNo('B20240301-001');
    expect(a.normalized).toBe('B-20240301-001');
    expect(a.normalized).toBe(b.normalized);
    expect(b.normalized).toBe(c.normalized);
    expect(a.changes).toContain('pad-seq-zero');
  });

  it('② 连字符与下划线异写收敛', () => {
    expect(normalizeLotNo('B-2024-03-02-002').normalized).toBe('B-20240302-002');
    expect(normalizeLotNo('B_20240302_002').normalized).toBe('B-20240302-002');
    expect(normalizeLotNo('B20240302002').normalized).toBe('B-20240302-002');
  });

  it('③ 年份简写展开为完整日期', () => {
    const r = normalizeLotNo('B240302-003');
    expect(r.normalized).toBe('B-20240302-003');
    expect(r.changes).toContain('expand-year-shorthand');
    expect(normalizeLotNo('B240302-003', NORMALIZE_POLICIES['pad3-no-year-expand']).error).toContain(
      'INVALID_LOT_NO'
    );
  });

  it('④ 大小写差异折叠', () => {
    expect(normalizeLotNo('b20240301-001').normalized).toBe('B-20240301-001');
    expect(normalizeLotNo('b20240301-001').changes).toContain('uppercase');
  });

  it('⑤ 首尾与中间空白、全角字符归一化', () => {
    expect(normalizeLotNo('  Ｂ 20240301 001  ').normalized).toBe('B-20240301-001');
    expect(normalizeLotNo('＜LOT-P12-20240501-011＞').normalized).toBe('LOTP12-20240501-011');
  });

  it('⑥ 重复批次号归一化结果相同（去重由判定层完成，键层不制造差异）', () => {
    const a = normalizeLotNo('B20240302-002');
    const b = normalizeLotNo('B20240302-002');
    expect(a.normalized).toBe(b.normalized);
    expect(a.policy).toEqual(b.policy);
  });

  it('⑦ 日期文本化批号与 Excel 风格连写收敛', () => {
    expect(normalizeLotNo('B2024-03-01-001').normalized).toBe('B-20240301-001');
    expect(normalizeLotNo('B2024/03/01/001').normalized).toBe('B-20240301-001');
  });
});

describe('归一化策略与幂等 / 不碰撞', () => {
  const samples = [
    'B20240301-1',
    'B-2024-03-02-002',
    'B240302-003',
    'b20240301-001',
    '  Ｂ 20240301 001  ',
    'LOT-P01-20240301-001',
    'B20240301-0001',
  ];

  it('幂等断言：对全部样例 normalize(normalize(x)) === normalize(x)', () => {
    for (const sample of samples) {
      const once = normalizeLotNo(sample);
      expect(once.error, sample).toBeUndefined();
      const twice = normalizeLotNo(once.normalized);
      expect(twice.normalized, sample).toBe(once.normalized);
    }
  });

  it('不碰撞断言：日期、序号、前缀不同的近似批号不产生同一归一化结果', () => {
    const distinct = [
      'B20240301-001',
      'B20240302-001',
      'B20240301-002',
      'B20240301-0001',
      'C20240301-001',
      'LOTP01-20240301-001',
      'LOTP02-20240301-001',
      'B240302-009',
    ];
    const normalized = distinct.map((raw) => normalizeLotNo(raw).normalized);
    expect(new Set(normalized).size).toBe(distinct.length);
  });

  it('保留/剥离前导零策略可切换且策略名可持久化', () => {
    expect(normalizeLotNo('B20240301-1', { leadingZero: 'preserve', yearShorthand: 'expand-2000s' }).normalized).toBe(
      'B-20240301-1'
    );
    expect(normalizeLotNo('B20240301-001', { leadingZero: 'strip', yearShorthand: 'expand-2000s' }).normalized).toBe(
      'B-20240301-1'
    );
    expect(normalizePolicyName(DEFAULT_NORMALIZE_POLICY)).toBe('pad3-2000s');
    expect(resolveNormalizePolicy('pad3-2000s')).toEqual(DEFAULT_NORMALIZE_POLICY);
    expect(() => resolveNormalizePolicy('unknown')).toThrow('UNKNOWN_NORMALIZE_POLICY');
  });

  it('非法批号显式报错，不猜不吞', () => {
    expect(normalizeLotNo('B20241301-001').error).toContain('INVALID_LOT_NO');
    expect(normalizeLotNo('B20240301-ABC').error).toContain('INVALID_LOT_NO');
    expect(normalizeLotNo('').error).toContain('INVALID_LOT_NO');
  });
});
