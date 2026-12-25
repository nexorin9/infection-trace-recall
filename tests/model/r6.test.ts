/**
 * 任务 35：R6 受限语义归并（跨表述 / 低置信丢弃 / 模型不可达不阻断）。
 * 本地协议替身，非最终对接方式。
 */

import { describe, expect, it } from 'vitest';

import { ModelGateway, type ModelConfig } from '../../src/model/gateway.js';
import { mergeSiteDescription, ruleSiteCandidates, toManualConfirmCandidates } from '../../src/trace/r6-merge.js';

function stubGateway(content: string): ModelGateway {
  const config: ModelConfig = { baseUrl: 'http://127.0.0.1:1', apiKey: '<KEY>', name: '<MODEL>', timeoutMs: 100, maxRetries: 0 };
  return new ModelGateway(config, (async () =>
    new Response(
      JSON.stringify({
        id: '<CHAT-R6>',
        model: '<MODEL>',
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 20, completion_tokens: 30, total_tokens: 50 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )) as typeof fetch);
}

describe('R6 受限语义归并', () => {
  it('跨表述归并：输出候选编码 + 证据句 + 置信，接入待人工确认候选且不出现判定语义', async () => {
    const gateway = stubGateway(
      JSON.stringify({
        candidates: [
          { surgery_code: 'ORTHO-KNEE', evidence_sentence: '“膝关节切口红肿渗液”指向膝关节手术', confidence: 0.91 },
          { surgery_code: 'ORTHO-HIP', evidence_sentence: '“下肢切口”可能涉及髋关节', confidence: 0.45 },
        ],
      })
    );
    const result = await mergeSiteDescription(
      {
        infectionSiteCode: 'SITE-DESC-UNCLEAR',
        surgeryCode: 'ORTHO-KNEE',
        infectionSiteDesc: '膝关节切口红肿渗液',
        candidateCodes: ['ORTHO-KNEE', 'ORTHO-HIP'],
      },
      gateway
    );
    expect(result.called).toBe(true);
    expect(result.ruleHit).toBe(false);
    expect(result.candidates.length).toBe(1);
    expect(result.candidates[0]?.surgeryCode).toBe('ORTHO-KNEE');
    expect(result.candidates[0]?.evidenceSentence).toContain('膝关节');
    expect(result.discarded.length).toBe(1);
    expect(result.discarded[0]?.confidence).toBe(0.45);
    const manual = toManualConfirmCandidates(result, {
      key: { lotNo: '<LOT-R6>', sterilizerId: 'SSD-A01', sterilizeDate: '2024-03-01' },
      orNo: '<OR-R6>',
      sourceFile: '<LIS>',
      lineNo: 5,
    });
    expect(manual.decision).toBe('reject');
    expect(manual.verdicts).toEqual([]);
    expect(manual.candidates.length).toBe(1);
    expect(JSON.stringify(result)).not.toContain('已判定');
    expect(JSON.stringify(manual)).not.toContain('已判定');
    expect(JSON.stringify(manual)).not.toContain('"linked"');
  });

  it('规则命中时不调用模型', async () => {
    expect(ruleSiteCandidates({ infectionSiteCode: 'SSI-ORTHO-KNEE', surgeryCode: 'ORTHO-KNEE' }).length).toBe(1);
    const result = await mergeSiteDescription(
      { infectionSiteCode: 'SSI-ORTHO-KNEE', surgeryCode: 'ORTHO-KNEE', infectionSiteDesc: '膝关节切口红肿' },
      stubGateway('{"candidates":[]}')
    );
    expect(result.called).toBe(false);
    expect(result.ruleHit).toBe(true);
  });

  it('模型不可达时不阻断：降级为空候选且标注模型不可达', async () => {
    const gateway = new ModelGateway(
      { baseUrl: 'http://127.0.0.1:1', apiKey: '<KEY>', name: '<MODEL>', timeoutMs: 100, maxRetries: 0 },
      (async () => {
        throw new Error('ECONNREFUSED');
      }) as typeof fetch
    );
    const result = await mergeSiteDescription(
      { infectionSiteCode: 'UTI', surgeryCode: 'ORTHO-HIP', infectionSiteDesc: '下肢切口红肿' },
      gateway
    );
    expect(result.degraded).toBe(true);
    expect(result.candidates).toEqual([]);
    expect(result.note).toContain('模型不可达');
    expect(result.audit?.degraded).toBe(true);
  });
});
