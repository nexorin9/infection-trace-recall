/**
 * 任务 21：四节点追查编排（全链路成功 / 中间失败 / 重复触发幂等）。
 */

import { describe, expect, it } from 'vitest';

import { orchestrateTrace, TRACE_NODES, type NodeFetcher } from '../../src/trace/run.js';

function allFetchers(counter?: { n: number }): Record<(typeof TRACE_NODES)[number], NodeFetcher> {
  const make = (label: string): NodeFetcher => () => {
    if (counter) {
      counter.n++;
    }
    return { ok: true, value: label, application: true };
  };
  return { 病例: make('case'), 台次: make('or'), 批次: make('batch'), 同批台次: make('same') };
}

describe('四节点追查编排', () => {
  it('全链路成功：四个节点都有受理级与应用级状态', () => {
    const run = orchestrateTrace({
      runId: '<RUN-1>',
      caseNo: '<CASE-1>',
      chainVersion: 'chain-v1',
      fetchers: allFetchers(),
    });
    expect(run.nodes.map((n) => n.node)).toEqual([...TRACE_NODES]);
    expect(run.nodes.every((n) => n.acceptance === 'yes' && n.application === 'yes')).toBe(true);
    expect(run.state).toBe('traced_all');
    expect(run.fetchCount).toBe(4);
  });

  it('中间节点失败：后续标 skipped 带 UPSTREAM_FAILED，不静默停摆', () => {
    const fetchers = allFetchers();
    fetchers['台次'] = () => ({ ok: false, code: 'SOURCE_UNAVAILABLE' });
    const run = orchestrateTrace({
      runId: '<RUN-2>',
      caseNo: '<CASE-2>',
      chainVersion: 'chain-v1',
      fetchers,
    });
    expect(run.nodes[1]?.reasonCode).toBe('SOURCE_UNAVAILABLE');
    expect(run.nodes[2]?.acceptance).toBe('skipped');
    expect(run.nodes[3]?.reasonCode).toBe('UPSTREAM_FAILED');
    expect(run.fetchCount).toBe(2);
  });

  it('重复触发幂等：同 case_no 且链版本未变时复用已有 run，不重复取数', () => {
    const counter = { n: 0 };
    const first = orchestrateTrace({
      runId: '<RUN-3>',
      caseNo: '<CASE-3>',
      chainVersion: 'chain-v1',
      fetchers: allFetchers(counter),
    });
    const second = orchestrateTrace({
      runId: '<RUN-4>',
      caseNo: '<CASE-3>',
      chainVersion: 'chain-v1',
      fetchers: allFetchers(counter),
      existing: first,
    });
    expect(second).toBe(first);
    expect(counter.n).toBe(4);
  });

  it('链版本变化时重新取数', () => {
    const counter = { n: 0 };
    const first = orchestrateTrace({
      runId: '<RUN-5>',
      caseNo: '<CASE-5>',
      chainVersion: 'chain-v1',
      fetchers: allFetchers(counter),
    });
    orchestrateTrace({
      runId: '<RUN-6>',
      caseNo: '<CASE-5>',
      chainVersion: 'chain-v2',
      fetchers: allFetchers(counter),
      existing: first,
    });
    expect(counter.n).toBe(8);
  });
});
