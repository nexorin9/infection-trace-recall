/**
 * 任务 34：模型调用审计元数据字段齐全且不含 PHI。
 */

import { describe, expect, it } from 'vitest';

import { callModelWithDegrade, ModelAuditStore, redactForModel } from '../../src/model/degrade.js';
import { ModelGateway, type ModelConfig } from '../../src/model/gateway.js';

const CONFIG: ModelConfig = {
  baseUrl: 'http://127.0.0.1:1',
  apiKey: '<KEY>',
  name: '<MODEL>',
  timeoutMs: 100,
  maxRetries: 0,
};

describe('模型调用审计元数据', () => {
  it('字段齐全且不落 PHI；送模型提示词只含部位候选集与感染部位描述', async () => {
    const store = new ModelAuditStore();
    const gateway = new ModelGateway(CONFIG, (async () => {
      throw new Error('ECONNREFUSED');
    }) as typeof fetch);
    const { request, promptHash } = redactForModel({
      surgeryCodeCandidates: ['ORTHO-KNEE', 'ABDO-CHOLE'],
      infectionSiteDesc: '膝关节切口红肿渗液',
    });
    const prompt = request.messages[1]?.content ?? '';
    expect(prompt).toContain('ORTHO-KNEE');
    expect(prompt).not.toContain('<CASE-');
    expect(promptHash.length).toBe(64);

    const result = await callModelWithDegrade(
      gateway,
      { surgeryCodeCandidates: ['ORTHO-KNEE'], infectionSiteDesc: '膝关节切口红肿渗液' },
      { traceId: '<TRACE-AUDIT>' }
    );
    store.append(result.audit);
    expect(result.ok).toBe(false);
    const record = store.list()[0];
    expect(record).toBeDefined();
    for (const key of [
      'traceId',
      'model',
      'promptHash',
      'promptTokens',
      'completionTokens',
      'totalTokens',
      'durationMs',
      'degraded',
      'reason',
      'at',
    ] as const) {
      expect(record?.[key], `审计字段 ${key} 齐全`).not.toBeUndefined();
    }
    const serialized = JSON.stringify(store.list());
    for (const phi of ['姓名', '身份证', '住院号', 'patient_name', 'id_card', 'admission_no']) {
      expect(serialized).not.toContain(phi);
    }
  });
});
