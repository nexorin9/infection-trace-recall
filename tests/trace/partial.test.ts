/**
 * 任务 22：部分完成态（全缺 / 缺一 / 缺二）。
 */

import { describe, expect, it } from 'vitest';

import { transition } from '../../src/trace/node-state.js';
import { summarizePartial } from '../../src/trace/partial.js';
import { orchestrateTrace, TRACE_NODES, type NodeFetcher } from '../../src/trace/run.js';

function fetchers(fail: string[]): Record<(typeof TRACE_NODES)[number], NodeFetcher> {
  return Object.fromEntries(
    TRACE_NODES.map((node) => [
      node,
      () =>
        fail.includes(node)
          ? { ok: false, code: node === '批次' ? 'PERMISSION_DENIED' : 'SOURCE_UNAVAILABLE' }
          : { ok: true, application: true },
    ])
  ) as Record<(typeof TRACE_NODES)[number], NodeFetcher>;
}

function runWith(fail: string[]) {
  return orchestrateTrace({
    runId: '<RUN-P>',
    caseNo: '<CASE-P>',
    chainVersion: 'chain-v1',
    fetchers: fetchers(fail),
  });
}

describe('部分完成态', () => {
  it('全缺：未关联段 4 条，每条带节点名/原因码/缺失源/可重试标志', () => {
    const summary = summarizePartial(runWith(['病例', '台次', '批次', '同批台次']));
    expect(summary.unlinked.length).toBe(4);
    expect(summary.tracedKind).toBe('traced_partial');
    for (const entry of summary.unlinked) {
      expect(entry.node.length).toBeGreaterThan(0);
      expect(entry.reasonCode.length).toBeGreaterThan(0);
      expect(entry.missingSource.length).toBeGreaterThan(0);
      expect(typeof entry.retryable).toBe('boolean');
    }
  });

  it('缺一节点：未关联段列出失败节点与因上游失败跳过的节点，原因码正确', () => {
    const summary = summarizePartial(runWith(['批次']));
    expect(summary.unlinked.length).toBe(2);
    expect(summary.unlinked[0]?.node).toBe('批次');
    expect(summary.unlinked[0]?.reasonCode).toBe('PERMISSION_DENIED');
    expect(summary.unlinked[0]?.retryable).toBe(false);
    expect(summary.unlinked[1]?.node).toBe('同批台次');
    expect(summary.unlinked[1]?.reasonCode).toBe('UPSTREAM_FAILED');
    expect(summary.unlinked[1]?.retryable).toBe(true);
  });

  it('缺两节点：未关联段与 traced(部分) 区分，仍可推进人工确认', () => {
    const summary = summarizePartial(runWith(['台次', '批次']));
    expect(summary.unlinked.length).toBe(3);
    expect(summary.tracedKind).toBe('traced_partial');
    expect(summary.canAdvanceToConfirm).toBe(true);
    const audit = transition(summary.tracedKind, 'awaiting_confirm');
    expect(audit[0]?.to).toBe('awaiting_confirm');
  });

  it('全关联：未关联段为空且 traced(全部)，同样可推进人工确认', () => {
    const summary = summarizePartial(runWith([]));
    expect(summary.unlinked).toEqual([]);
    expect(summary.tracedKind).toBe('traced_all');
    expect(summary.canAdvanceToConfirm).toBe(true);
    const audit = transition(summary.tracedKind, 'awaiting_confirm');
    expect(audit[0]?.to).toBe('awaiting_confirm');
  });
});
