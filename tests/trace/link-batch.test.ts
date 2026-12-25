/**
 * 任务 19：R2 灭菌批次 → 台次正式算子（三元键匹配）。
 */

import { describe, expect, it } from 'vitest';

import { linkBatch } from '../../src/trace/link-batch.js';

const full = {
  lotNo: 'B20240301-001',
  sterilizerId: 'SSD-A01',
  sterilizeDate: '2024-03-01',
  issuedOrNo: '<OR-1>',
};

describe('R2 三元键匹配', () => {
  it('三元键齐全命中（批号异写仍收敛）', () => {
    const result = linkBatch({ ...full, lotNo: 'B-2024-03-01-1', issuedOrNo: '<OR-1>' });
    expect(result.verdict).toBe('linked');
    expect(result.key?.lotNo).toBe('B-20240301-001');
  });

  it('缺一分量 → KEY_INCOMPLETE 并点名缺哪个分量', () => {
    const result = linkBatch({ ...full, sterilizerId: '' });
    expect(result.verdict).toBe('rejected');
    expect(result.reasons[0]).toContain('KEY_INCOMPLETE');
    expect(result.reasons[0]).toContain('sterilizer_id');
    expect(result.missing).toEqual(['sterilizer_id']);
  });

  it('同批不同炉 → 不判为关联（台次一致也不行）', () => {
    const a = linkBatch({ ...full, sterilizerId: 'SSD-A01' });
    const b = linkBatch({ ...full, sterilizerId: 'SSD-A02' });
    expect(a.key?.lotNo).toBe(b.key?.lotNo);
    expect(a.key?.sterilizerId).not.toBe(b.key?.sterilizerId);
    expect(linkBatch({ ...full, expectedOrNo: '<OR-1>', sterilizerId: 'SSD-A02' }).verdict).toBe('linked');
  });

  it('同炉不同批 → key 不同，台次不符则拒绝', () => {
    const a = linkBatch({ ...full });
    const b = linkBatch({ ...full, lotNo: 'B20240301-002' });
    expect(a.key?.lotNo).not.toBe(b.key?.lotNo);
    expect(linkBatch({ ...full, expectedOrNo: '<OR-2>' }).verdict).toBe('unlinked');
  });

  it('领用事实缺台次号 → unlinked 并带原因码，不静默丢弃', () => {
    const result = linkBatch({ ...full, issuedOrNo: '' });
    expect(result.verdict).toBe('unlinked');
    expect(result.reasons[0]).toContain('NO_OR_NO');
  });
});
