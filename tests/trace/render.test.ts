/**
 * 任务 24：关联链 → Card AST 渲染（每条结论带原文锚点）。
 */

import { describe, expect, it } from 'vitest';

import { renderCard, type CardAnchor, type CardBody } from '../../src/im/card.js';
import type { AmbiguityCandidate } from '../../src/trace/ambiguity.js';
import { renderChainToCardAst, renderChainToCardBody } from '../../src/trace/render.js';
import { TRACE_NODES, type TraceNode, type TraceRun } from '../../src/trace/run.js';

function makeRun(fail: TraceNode[] = []): TraceRun {
  let failed = false;
  return {
    runId: '<RUN-R>',
    caseNo: '<CASE-R>',
    chainVersion: 'chain-v1',
    state: fail.length === 0 ? 'traced_all' : 'traced_partial',
    fetchCount: TRACE_NODES.length,
    nodes: TRACE_NODES.map((node) => {
      if (failed) {
        return { node, acceptance: 'skipped' as const, application: 'skipped' as const, reasonCode: 'UPSTREAM_FAILED', value: '' };
      }
      if (fail.includes(node)) {
        failed = true;
        return { node, acceptance: 'no' as const, application: 'no' as const, reasonCode: 'SOURCE_UNAVAILABLE', value: '' };
      }
      return { node, acceptance: 'yes' as const, application: 'yes' as const, reasonCode: '', value: `<V-${node}>` };
    }),
  };
}

function anchorsFor(run: TraceRun): Partial<Record<TraceNode, CardAnchor>> {
  return Object.fromEntries(
    run.nodes.map((entry, index) => [entry.node, { sourceFile: `<LEDGER-${entry.node}>`, lineNo: index + 2 }])
  ) as Partial<Record<TraceNode, CardAnchor>>;
}

function assertAnchors(body: CardBody): void {
  const nodes = body.sections.flatMap((section) => section.nodes);
  expect(nodes.length).toBeGreaterThan(0);
  for (const node of nodes) {
    expect(node.anchor, `${node.key} 锚点不可为空`).toBeDefined();
    expect((node.anchor as CardAnchor).sourceFile.length).toBeGreaterThan(0);
    expect((node.anchor as CardAnchor).lineNo).toBeGreaterThan(0);
  }
}

describe('关联链 → Card AST 渲染', () => {
  it('全关联：三段齐备、溯源顺序为病例→台次→批次→同批台次、所有节点锚点非空', () => {
    const run = makeRun([]);
    const ast = renderChainToCardAst({ run, anchors: anchorsFor(run) });
    expect(ast.sections.map((s) => s.kind)).toEqual(['summary', 'chain', 'unlinked', 'candidates']);
    expect(ast.sections[0]?.title).toBe('关联结论');
    expect(ast.sections[2]?.title).toBe('未关联上的节点');
    expect(ast.sections[3]?.title).toBe('待人工确认的候选');
    for (const section of ast.sections) {
      expect((section.nodes?.length ?? 0) + (section.fields?.length ?? 0)).toBeGreaterThan(0);
    }
    const chain = ast.sections[1]?.nodes ?? [];
    expect(chain.map((n) => n.title)).toEqual([...TRACE_NODES]);
    expect(chain.every((n) => n.status === 'linked')).toBe(true);
    const body = renderCard(ast);
    expect(body.header.status).toBe('linked');
    expect(body.actions.filter((a) => a.kind === 'primary').length).toBe(1);
    assertAnchors(body);
  });

  it('部分缺失：未关联段点名缺失节点与原因码，且所有节点锚点非空', () => {
    const run = makeRun(['批次']);
    const ast = renderChainToCardAst({ run, anchors: anchorsFor(run) });
    const body = renderChainToCardBody({ run, anchors: anchorsFor(run) });
    const unlinked = body.sections.find((s) => s.kind === 'unlinked');
    expect(unlinked?.nodes.length).toBe(2);
    expect(unlinked?.nodes[0]?.title).toBe('批次');
    expect(unlinked?.nodes[0]?.fields.some((f) => f.value === 'SOURCE_UNAVAILABLE')).toBe(true);
    expect(unlinked?.nodes[1]?.fields.some((f) => f.value === 'UPSTREAM_FAILED')).toBe(true);
    expect(body.header.status).toBe('tracing');
    expect(ast.sections[3]?.fields?.[0]?.value).toContain('R7 基数检查通过');
    assertAnchors(body);
  });

  it('全部拒判：结论为空判定、候选段逐条带锚点且未关联段不为空白', () => {
    const run = makeRun(['病例', '台次', '批次', '同批台次']);
    const candidates: AmbiguityCandidate[] = [
      {
        key: { lotNo: '<LOT-A>', sterilizerId: '<SSD-A>', sterilizeDate: '2024-03-01' },
        keyText: '<LOT-A>|<SSD-A>|2024-03-01',
        orNo: '<OR-A>',
        sourceFile: '<LEDGER-A>',
        lineNo: 7,
      },
      {
        key: { lotNo: '<LOT-B>', sterilizerId: '<SSD-B>', sterilizeDate: '2024-03-01' },
        keyText: '<LOT-B>|<SSD-B>|2024-03-01',
        orNo: '<OR-B>',
        sourceFile: '<LEDGER-B>',
        lineNo: 9,
      },
    ];
    const body = renderChainToCardBody({
      run,
      anchors: anchorsFor(run),
      candidates,
      conclusion: '基数歧义，已拒判：2 条候选待人工确认',
    });
    expect(body.header.status).toBe('pending');
    expect(body.header.subtitle).toContain('已拒判');
    const candidateSection = body.sections.find((s) => s.kind === 'candidates');
    expect(candidateSection?.nodes.length).toBe(2);
    expect(candidateSection?.nodes.map((n) => n.anchor?.lineNo)).toEqual([7, 9]);
    const unlinkedSection = body.sections.find((s) => s.kind === 'unlinked');
    expect(unlinkedSection?.nodes.length).toBe(4);
    assertAnchors(body);
  });

  it('缺锚点直接抛 ANCHOR_MISSING，不产出点不开的卡片', () => {
    const run = makeRun([]);
    expect(() => renderChainToCardAst({ run, anchors: {} })).toThrow(/ANCHOR_MISSING/u);
  });
});
