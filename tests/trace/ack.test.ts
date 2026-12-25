/**
 * 任务 16：两级回执语义与超时挂起不丢弃。
 */

import { describe, expect, it } from 'vitest';

import { classifyAck, collectAcks, recordRetry } from '../../src/trace/ack.js';

describe('受理级 / 应用级两级回执', () => {
  it('正常两级回执：受理级与应用级均为 yes', () => {
    const row = classifyAck({ accepted: true, applicationResult: { linked: true } }, false);
    expect(row.acceptance).toBe('yes');
    expect(row.application).toBe('yes');
    expect(row.level).toBe('application');
  });

  it('只有受理级：对端已接收但尚未产出判定', () => {
    const row = classifyAck({ accepted: true }, false);
    expect(row.acceptance).toBe('yes');
    expect(row.application).toBe('no');
    expect(row.level).toBe('acceptance');
  });

  it('超时挂起：节点进 pending 并出现在未关联段，不消失', () => {
    const result = collectAcks(
      ['病例', '台次', '批次'],
      { 病例: { accepted: true, applicationResult: 'ok' }, 台次: { accepted: true } },
      1000,
      { 批次: true }
    );
    expect(result.rows.find((r) => r.node === '批次')?.errorCode).toBe('TIMEOUT');
    expect(result.pending.map((p) => p.node)).toContain('批次');
    expect(result.unlinkedSection.find((u) => u.node === '批次')?.reason).toBe('TIMEOUT');
    expect(result.unlinkedSection.find((u) => u.node === '批次')?.retryable).toBe(true);
    expect(recordRetry(result.pending[0] as NonNullable<typeof result.pending[0]>, 2000).retries).toBe(1);
  });

  it('对端报错：失败带错误码并落未关联段', () => {
    const result = collectAcks(['LIS'], { LIS: { errorCode: 'BUSINESS_ERROR' } }, 1000);
    expect(result.rows[0]?.level).toBe('failed');
    expect(result.rows[0]?.errorCode).toBe('BUSINESS_ERROR');
    expect(result.unlinkedSection[0]?.reason).toBe('BUSINESS_ERROR');
    expect(result.unlinkedSection[0]?.retryable).toBe(true);
  });
});
