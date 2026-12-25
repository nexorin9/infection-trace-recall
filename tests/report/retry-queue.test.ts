/**
 * 任务 39：幂等重投 ≤ 3 次 + pending_writeback 升级 + 人工补报解除。
 */

import { describe, expect, it } from 'vitest';

import { reportIdempotencyKey, type SendReportInput, type SendReportResult } from '../../src/report/outbound.js';
import { ESCALATION_TEXT, RetryQueue } from '../../src/report/retry-queue.js';

function failedResult(input: SendReportInput): SendReportResult {
  return {
    ok: false,
    code: 'NETWORK_ERROR',
    reason: 'timeout',
    outboundCalls: 1,
  };
}

function acceptedResult(input: SendReportInput): SendReportResult {
  return {
    ok: true,
    state: 'acceptance_only',
    receiptNo: '',
    idempotencyKey: reportIdempotencyKey(input.caseNo, input.chainVersion),
    outboundCalls: 1,
    record: {
      idempotencyKey: reportIdempotencyKey(input.caseNo, input.chainVersion),
      caseNo: input.caseNo,
      chainVersion: input.chainVersion,
      state: 'acceptance_only',
      acceptanceAck: true,
      applicationAck: false,
      receiptNo: '',
      ws670MapVersion: 'ws670-map-v1',
      payload: {},
      attempts: 1,
    },
  };
}

describe('幂等重投队列', () => {
  it('重投 1/2/3 次带同一幂等键与指数退避，超次置 pending_writeback 且只发 1 条升级消息', async () => {
    let now = 1000;
    const queue = new RetryQueue({ backoffMs: 1000, now: () => now });
    const input: SendReportInput = { caseNo: '<CASE-R>', chainVersion: 'chain-v1', record: { caseNo: '<CASE-R>' } };
    queue.enqueue(input, 'timeout');
    const sentKeys: string[] = [];
    const escalations: string[] = [];
    const send = async (arg: SendReportInput): Promise<SendReportResult> => {
      sentKeys.push(reportIdempotencyKey(arg.caseNo, arg.chainVersion));
      return failedResult(arg);
    };
    const escalate = (msg: { text: string }) => {
      escalations.push(msg.text);
    };

    await queue.flush(send, escalate); // 第 1 次
    expect(queue.getEntry(reportIdempotencyKey('<CASE-R>', 'chain-v1'))?.attempts).toBe(1);
    expect(queue.getEntry(reportIdempotencyKey('<CASE-R>', 'chain-v1'))?.nextAt).toBe(2000);
    expect(escalations.length).toBe(0);

    now = 2000;
    await queue.flush(send, escalate); // 第 2 次
    expect(queue.getEntry(reportIdempotencyKey('<CASE-R>', 'chain-v1'))?.attempts).toBe(2);
    expect(queue.getEntry(reportIdempotencyKey('<CASE-R>', 'chain-v1'))?.nextAt).toBe(4000);

    now = 4000;
    await queue.flush(send, escalate); // 第 3 次 → 超次
    await queue.flush(send, escalate); // 重复冲刷，不应再升级
    const entry = queue.getEntry(reportIdempotencyKey('<CASE-R>', 'chain-v1'));
    expect(entry?.state).toBe('pending_writeback');
    expect(entry?.attempts).toBe(3);
    expect(sentKeys).toEqual(['<CASE-R>|chain-v1', '<CASE-R>|chain-v1', '<CASE-R>|chain-v1']);
    expect(escalations).toEqual([ESCALATION_TEXT]);
    expect(escalations[0]).toContain('已重投 3 次仍未拿到回执号，需人工到区域平台确认');
    expect(queue.getEscalations().length).toBe(1);
  });

  it('仅拿到受理级回执也算未拿到回执号，继续重投直到超次', async () => {
    let now = 1000;
    const queue = new RetryQueue({ backoffMs: 10, now: () => now });
    const key = reportIdempotencyKey('<CASE-ACC>', 'chain-v1');
    queue.enqueue({ caseNo: '<CASE-ACC>', chainVersion: 'chain-v1', record: {} });
    const accepted = acceptedResult({ caseNo: '<CASE-ACC>', chainVersion: 'chain-v1', record: {} });
    for (let i = 0; i < 3; i++) {
      now += i === 0 ? 0 : 100;
      await queue.flush(async () => accepted, () => {});
    }
    expect(queue.getEntry(key)?.state).toBe('pending_writeback');
    expect(queue.getEntry(key)?.lastError).toContain('ACCEPTANCE_ONLY');
  });

  it('人工补报成功后回填回执号并解除 pending_writeback', async () => {
    let now = 1000;
    const queue = new RetryQueue({ backoffMs: 1, now: () => now });
    const key = reportIdempotencyKey('<CASE-M>', 'chain-v1');
    queue.enqueue({ caseNo: '<CASE-M>', chainVersion: 'chain-v1', record: {} });
    for (let i = 0; i < 3; i++) {
      now += i === 0 ? 0 : 10;
      await queue.flush(async (input) => failedResult(input), () => {});
    }
    expect(queue.getEntry(key)?.state).toBe('pending_writeback');
    expect(queue.manualResolve(key, '<ACK-MANUAL>')).toBe(true);
    expect(queue.getEntry(key)?.state).toBe('reported');
    expect(queue.getEntry(key)?.receiptNo).toBe('<ACK-MANUAL>');
    expect(queue.manualResolve(key, '<ACK-AGAIN>')).toBe(false);
    expect(queue.getEntry(key)?.receiptNo).toBe('<ACK-MANUAL>');
  });
});
