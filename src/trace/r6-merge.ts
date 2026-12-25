/**
 * R6 感染部位描述 → 手术部位编码候选集（受限语义归并）。
 *
 * R6 无官方条款（感染部位口径与手术部位编码口径不同源），规则在此必然全空——
 * 固定工作流做不到跨表述归并，纯检索只能把原文找回来。因此仅在规则命中为空时调用模型；
 * 模型只输出候选集 + 证据句 + 置信，不产出判定、不推进状态。
 * 置信低于阈值的候选直接丢弃并记录；模型不可达时不阻断主路径。
 */

import { z } from 'zod';

import { type ModelAuditRecord, callModelWithDegrade } from '../model/degrade.js';
import type { ModelGateway } from '../model/gateway.js';
import type { AmbiguityCandidate, AmbiguityResult } from './ambiguity.js';
import type { BatchTripleKey } from '../keys/triple-key.js';

export const DEFAULT_CONFIDENCE_THRESHOLD = 0.6;

export const MergeCandidateSchema = z.object({
  surgery_code: z.string().min(1),
  evidence_sentence: z.string().min(1),
  confidence: z.number().min(0).max(1),
});

export const MergeResponseSchema = z.object({
  candidates: z.array(MergeCandidateSchema).default([]),
});

export type MergeCandidate = {
  surgeryCode: string;
  evidenceSentence: string;
  confidence: number;
};

export type R6MergeResult = {
  /** 规则是否已有命中；有命中时不调用模型。 */
  ruleHit: boolean;
  called: boolean;
  degraded: boolean;
  /** 仅候选与草稿，不含任何判定语义。 */
  candidates: MergeCandidate[];
  discarded: MergeCandidate[];
  audit?: ModelAuditRecord;
  note: string;
};

/** 规则命中：仅当 infectionSiteCode 精确等于 SSI-<手术编码> 时视为规则可判。 */
export function ruleSiteCandidates(input: {
  infectionSiteCode: string;
  surgeryCode: string;
}): MergeCandidate[] {
  const site = input.infectionSiteCode.trim().toUpperCase();
  const surgery = input.surgeryCode.trim().toUpperCase();
  if (surgery.length > 0 && site === `SSI-${surgery}`) {
    return [{ surgeryCode: surgery, evidenceSentence: '规则命中：感染部位编码与手术编码精确同源', confidence: 1 }];
  }
  return [];
}

/** 受限语义归并：规则命中为空才调模型；输出只是候选与草稿。 */
export async function mergeSiteDescription(
  input: {
    infectionSiteCode: string;
    surgeryCode: string;
    infectionSiteDesc: string;
    candidateCodes?: string[];
  },
  gateway: ModelGateway,
  options: { confidenceThreshold?: number; traceId?: string } = {}
): Promise<R6MergeResult> {
  const ruleHits = ruleSiteCandidates(input);
  if (ruleHits.length > 0) {
    return {
      ruleHit: true,
      called: false,
      degraded: false,
      candidates: [],
      discarded: [],
      note: '规则已命中，无需调用模型',
    };
  }

  const call = await callModelWithDegrade(
    gateway,
    {
      surgeryCodeCandidates: input.candidateCodes ?? [input.surgeryCode].filter((v) => v.trim().length > 0),
      infectionSiteDesc: input.infectionSiteDesc,
    },
    { traceId: options.traceId }
  );
  const threshold = options.confidenceThreshold ?? DEFAULT_CONFIDENCE_THRESHOLD;
  if (!call.ok) {
    return {
      ruleHit: false,
      called: true,
      degraded: true,
      candidates: [],
      discarded: [],
      audit: call.audit,
      note: call.label,
    };
  }
  let parsed: z.infer<typeof MergeResponseSchema> = { candidates: [] };
  try {
    parsed = MergeResponseSchema.parse(JSON.parse(call.content) as unknown);
  } catch {
    return {
      ruleHit: false,
      called: true,
      degraded: true,
      candidates: [],
      discarded: [],
      audit: call.audit,
      note: '模型输出不符合候选集 schema，已降级为规则命中',
    };
  }
  const candidates: MergeCandidate[] = [];
  const discarded: MergeCandidate[] = [];
  for (const item of parsed.candidates) {
    const candidate: MergeCandidate = {
      surgeryCode: item.surgery_code,
      evidenceSentence: item.evidence_sentence,
      confidence: item.confidence,
    };
    if (candidate.confidence < threshold) {
      discarded.push(candidate);
    } else {
      candidates.push(candidate);
    }
  }
  return {
    ruleHit: false,
    called: true,
    degraded: false,
    candidates,
    discarded,
    audit: call.audit,
    note: '仅输出候选与草稿，需护士长确认后才可能推进',
  };
}

/** 模型输出 → 任务 20 的待人工确认候选结构；绝不包含「关联结论」判定。 */
export function toManualConfirmCandidates(
  result: R6MergeResult,
  target: { key: BatchTripleKey; orNo: string; sourceFile: string; lineNo: number }
): AmbiguityResult {
  const candidates: AmbiguityCandidate[] = result.candidates.map((candidate, index) => ({
    key: { ...target.key, lotNo: candidate.surgeryCode },
    keyText: `${candidate.surgeryCode} · ${candidate.evidenceSentence}（置信 ${candidate.confidence.toFixed(2)}）`,
    orNo: target.orNo,
    sourceFile: target.sourceFile,
    lineNo: target.lineNo + index,
  }));
  return {
    decision: 'reject',
    reasonCode: candidates.length > 0 ? 'R6_SEMANTIC_CANDIDATES' : 'R6_NO_CANDIDATE',
    verdicts: [],
    candidates,
  };
}
