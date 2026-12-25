/**
 * 任务 34：模型不可达时主路径照常产出，且标注降级。
 * 本地协议替身，非最终对接方式。
 */

import { describe, expect, it } from 'vitest';

import { ModelGateway, type ModelConfig } from '../../src/model/gateway.js';
import { callModelWithDegrade, DEGRADED_LABEL, ModelAuditStore } from '../../src/model/degrade.js';
import { evaluateKernel } from '../../src/trace/kernel.js';
import { renderChainToCardAst } from '../../src/trace/render.js';
import { TRACE_NODES } from '../../src/trace/run.js';

const UNREACHABLE_CONFIG: ModelConfig = {
  baseUrl: 'http://127.0.0.1:1',
  apiKey: '<KEY>',
  name: '<MODEL>',
  timeoutMs: 100,
  maxRetries: 2,
};

describe('模型超时/重试/降级', () => {
  it('模型不可达时重试 ≤ 2 次并降级，关联链/暴露面/卡片照常产出', async () => {
    const sleepCalls: number[] = [];
    const gateway = new ModelGateway(UNREACHABLE_CONFIG, (async () => {
      throw new Error('ECONNREFUSED');
    }) as typeof fetch);
    const auditStore = new ModelAuditStore();
    const result = await callModelWithDegrade(
      gateway,
      { surgeryCodeCandidates: ['ORTHO-KNEE', 'ABDO-CHOLE'], infectionSiteDesc: '膝关节切口红肿渗液' },
      { backoffMs: 10, sleep: async (ms) => { sleepCalls.push(ms); }, traceId: '<TRACE-D>' }
    );
    auditStore.append(result.audit);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.degraded).toBe(true);
      expect(result.label).toBe(DEGRADED_LABEL);
      expect(result.attempts).toBeLessThanOrEqual(3);
      expect(result.missingItems.length).toBeGreaterThan(0);
    }
    expect(sleepCalls).toEqual([10, 20]);

    // 确定性主路径完全不依赖模型。
    const run = evaluateKernel([
      {
        caseNo: '<CASE-D>',
        caseDate: '2024-03-07',
        infectionSiteCode: 'SSI-ORTHO-KNEE',
        surgeryCode: 'ORTHO-KNEE',
        incisionType: 'I',
        orNo: '<OR-D>',
        orStart: '2024-03-05T08:30:00',
        orEnd: '2024-03-05T10:15:00',
        specimenNo: '<SPEC-D>',
        pathogen: '金黄色葡萄球菌',
        sendDate: '2024-03-07',
        siteDesc: '膝关节切口红肿渗液',
        lotNo: '<LOT-D-20240301-001>',
        sterilizerId: 'SSD-A01',
        sterilizeDate: '2024-03-01',
        issuedOrNo: '<OR-D>',
        issuedAt: '2024-03-05T08:00:00',
      },
    ]);
    expect(run.decisions[0]?.verdict).toBe('linked');
    expect(run.exposure.groups.length).toBe(1);
    const anchors = Object.fromEntries(
      TRACE_NODES.map((node, i) => [node, { sourceFile: '<CSSD-LEDGER>', lineNo: i + 2 }])
    );
    const ast = renderChainToCardAst({ run: { runId: '<RUN-D>', caseNo: '<CASE-D>', chainVersion: 'chain-v1', state: 'traced_all', nodes: TRACE_NODES.map((node) => ({ node, acceptance: 'yes', application: 'yes', reasonCode: '', value: `<V-${node}>` })), fetchCount: 4 }, anchors });
    expect(ast.sections.length).toBe(4);
    expect(auditStore.list().length).toBe(1);
  });

  it('模型不可达时 HTTP 5xx 同样重试并降级', async () => {
    let calls = 0;
    const gateway = new ModelGateway(UNREACHABLE_CONFIG, (async () => {
      calls++;
      return new Response('{"err":"busy"}', { status: 503 });
    }) as typeof fetch);
    const result = await callModelWithDegrade(
      gateway,
      { surgeryCodeCandidates: ['ORTHO-KNEE'], infectionSiteDesc: '切口红肿' },
      { backoffMs: 1, sleep: async () => {} }
    );
    expect(result.ok).toBe(false);
    expect(calls).toBe(3);
  });
});
