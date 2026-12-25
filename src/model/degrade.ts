/**
 * 模型层②：超时 / 重试 / 降级 + 可审计调用元数据 + 不可达时主路径照常。
 *
 * 确定性基线先行：模型完全不可达时，关联链、暴露台次清单、召回核查卡与幂等上报
 * 照常产出，产出物显式标注「模型不可达，已降级为规则命中」并列出缺项清单。
 *
 * 送模型前字段级脱敏：只送手术部位候选集与感染部位描述，不送病例号 / 台次号 /
 * 标本号 / 批号 / 病原体 / 姓名 / 身份证号 / 住院号；审计元数据同样不落 PHI。
 */

import { createHash, randomUUID } from 'node:crypto';

import { type ModelCallResult, type ModelGateway, type ModelRequest } from './gateway.js';

export const DEGRADED_LABEL = '模型不可达，已降级为规则命中';

export type ModelAssistInput = {
  /** 手术部位候选编码集（脱敏后）。 */
  surgeryCodeCandidates: string[];
  /** 感染部位描述（脱敏后，不含姓名/住院号）。 */
  infectionSiteDesc: string;
};

export type ModelAuditRecord = {
  traceId: string;
  model: string;
  promptHash: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  durationMs: number;
  degraded: boolean;
  reason: string;
  at: string;
};

/** 字段级脱敏：仅输出手术部位候选集与感染部位描述，并给出 prompt 哈希。 */
export function redactForModel(input: ModelAssistInput): { request: ModelRequest; promptHash: string } {
  const candidates = input.surgeryCodeCandidates
    .map((code) => code.trim().toUpperCase())
    .filter((code) => /^[A-Z0-9-]+$/u.test(code))
    .slice(0, 50);
  const desc = input.infectionSiteDesc.replace(/\d{6,}/gu, '<NUM>').trim().slice(0, 200);
  const content = JSON.stringify({ surgeryCodeCandidates: candidates, infectionSiteDesc: desc });
  return {
    request: {
      messages: [
        {
          role: 'system',
          content: '仅输出手术部位编码候选集与证据句；不得输出判定结论，不得推进状态。',
        },
        { role: 'user', content },
      ],
      temperature: 0,
      max_tokens: 512,
      response_format: 'json_object',
    },
    promptHash: createHash('sha256').update(content).digest('hex'),
  };
}

export type DegradeResult =
  | { ok: true; content: string; attempts: number; audit: ModelAuditRecord }
  | {
      ok: false;
      degraded: true;
      code: string;
      label: typeof DEGRADED_LABEL;
      missingItems: string[];
      attempts: number;
      audit: ModelAuditRecord;
    };

export type DegradeOptions = {
  traceId?: string;
  maxRetries?: number;
  backoffMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

const RETRYABLE = new Set(['TIMEOUT', 'NETWORK_ERROR', 'HTTP_ERROR', 'SCHEMA_INVALID']);

/** 重试 ≤ 2 次（指数退避），仍失败则降级为「仅规则命中 + 缺项清单」，不阻塞主路径。 */
export async function callModelWithDegrade(
  gateway: ModelGateway,
  input: ModelAssistInput,
  options: DegradeOptions = {}
): Promise<DegradeResult> {
  const startedMs = options.now?.() ?? Date.now();
  const traceId = options.traceId ?? randomUUID();
  const maxRetries = Math.min(Math.max(Math.floor(options.maxRetries ?? gateway.getConfig().maxRetries), 0), 2);
  const backoffMs = options.backoffMs ?? 50;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const { request, promptHash } = redactForModel(input);

  let last: ModelCallResult | undefined;
  let attempts = 0;
  for (let i = 0; i <= maxRetries; i++) {
    last = await gateway.chat(request);
    attempts = last.attempts > 0 ? last.attempts : attempts + 1;
    if (last.ok) {
      break;
    }
    if (!RETRYABLE.has(last.code) || i === maxRetries) {
      break;
    }
    await sleep(backoffMs * 2 ** i);
  }

  const durationMs = (options.now?.() ?? Date.now()) - startedMs;
  const baseAudit = {
    traceId,
    model: gateway.getConfig().name,
    promptHash,
    durationMs,
    at: new Date().toISOString(),
  };
  if (last?.ok) {
    const audit: ModelAuditRecord = {
      ...baseAudit,
      promptTokens: last.response.usage?.prompt_tokens ?? 0,
      completionTokens: last.response.usage?.completion_tokens ?? 0,
      totalTokens: last.response.usage?.total_tokens ?? 0,
      degraded: false,
      reason: '',
    };
    return { ok: true, content: last.content, attempts, audit };
  }

  const audit: ModelAuditRecord = {
    ...baseAudit,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    degraded: true,
    reason: last?.reason ?? 'MODEL_UNREACHABLE',
  };
  return {
    ok: false,
    degraded: true,
    code: last?.code ?? 'MODEL_UNREACHABLE',
    label: DEGRADED_LABEL,
    missingItems: ['R6 感染部位描述→手术部位编码候选集（语义归并未执行）'],
    attempts,
    audit,
  };
}

/** 审计元数据落库（内存端口，可替换为 SQLite 实现；仅接收已脱敏的元数据）。 */
export class ModelAuditStore {
  private readonly records: ModelAuditRecord[] = [];

  append(record: ModelAuditRecord): ModelAuditRecord {
    this.records.push({ ...record });
    return record;
  }

  list(): readonly ModelAuditRecord[] {
    return [...this.records];
  }
}
