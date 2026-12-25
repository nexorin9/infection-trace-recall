/**
 * 任务 37：R4 必填数据元齐备性校验（先校验后出站）。
 * 改写自 packages/health-gorilla-core/src/aoe.ts 的逐 linkId 查缺语义。
 */

import { describe, expect, it } from 'vitest';

import { checkCompleteness, guardBeforeOutbound } from '../../src/report/completeness.js';
import { DEFAULT_WS670_MAP } from '../../src/report/ws670-map.js';

function fullRecord(): Record<string, unknown> {
  return Object.fromEntries(
    DEFAULT_WS670_MAP.filter((entry) => entry.required).map((entry) => [
      entry.internalField,
      entry.internalField === 'sameLotOrNos'
        ? ['<OR-1>']
        : entry.internalField === 'nurseConfirm'
          ? true
          : `<V-${entry.internalField}>`,
    ])
  );
}

describe('R4 必填数据元齐备性校验', () => {
  it('全齐备通过，出站调用 1 次', async () => {
    const record = fullRecord();
    const check = checkCompleteness(record);
    expect(check.ok).toBe(true);
    expect(check.missing).toEqual([]);
    let calls = 0;
    const guarded = await guardBeforeOutbound(record, async () => {
      calls++;
      return '<ACK-1>';
    });
    expect(guarded.ok).toBe(true);
    expect(calls).toBe(1);
  });

  it('缺一项：逐 linkId 列出缺项且不出站', async () => {
    const record = fullRecord();
    delete record.pathogen;
    const check = checkCompleteness(record);
    expect(check.ok).toBe(false);
    expect(check.missing.length).toBe(1);
    expect(check.missing[0]?.linkId).toBe('pathogen');
    expect(check.missing[0]?.label).toBe('病原体名称');
    let calls = 0;
    const guarded = await guardBeforeOutbound(record, async () => {
      calls++;
      return '<ACK-2>';
    });
    expect(guarded.ok).toBe(false);
    if (!guarded.ok) {
      expect(guarded.outboundCalls).toBe(0);
      expect(guarded.code).toBe('REQUIRED_FIELD_MISSING');
    }
    expect(calls).toBe(0);
  });

  it('缺多项：逐条列出全部缺项', () => {
    const record = fullRecord();
    delete record.pathogen;
    delete record.issuedOrNo;
    record.nurseConfirm = false;
    const check = checkCompleteness(record);
    expect(check.missing.map((m) => m.linkId)).toEqual(['pathogen', 'issued_or_no', 'nurse_confirm']);
  });

  it('缺项来源可定位：自动取数点名系统，人工填写点名岗位', () => {
    const record = fullRecord();
    delete record.pathogen;
    delete record.nurseConfirm;
    const missing = checkCompleteness(record).missing;
    expect(missing.find((m) => m.linkId === 'pathogen')?.sourceHint).toContain('LIS');
    expect(missing.find((m) => m.linkId === 'nurse_confirm')?.source).toBe('manual');
    expect(missing.find((m) => m.linkId === 'nurse_confirm')?.sourceHint).toContain('护士长');
  });
});
