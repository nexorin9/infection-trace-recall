/**
 * 标本号 → 病例号 → 台次号的二次绑定。
 *
 * LIS 接口直接给出标本号与病原体，但标本号 ≠ 手术台次号；必须经病例号二次绑定
 * 才能进入「病例 → 台次 → 批次」链。绑定不唯一时只列候选，绝不挑一个当结论。
 */

import { makeFailedRow, type FailedRow } from './errors.js';

export type BindingCandidate = {
  caseNo: string;
  orNo: string;
  sourceFile: string;
  lineNo: number;
};

export type BindingResult =
  | { status: 'bound'; specimenNo: string; caseNo: string; orNo: string; candidates: BindingCandidate[] }
  | { status: 'ambiguous'; specimenNo: string; caseNo: ''; orNo: ''; candidates: BindingCandidate[]; failedRow: FailedRow }
  | { status: 'unbound'; specimenNo: string; caseNo: ''; orNo: ''; candidates: BindingCandidate[]; failedRow: FailedRow };

export function bindSpecimenToCase(
  specimenNo: string,
  candidates: BindingCandidate[]
): BindingResult {
  if (candidates.length === 0) {
    return {
      status: 'unbound',
      specimenNo,
      caseNo: '',
      orNo: '',
      candidates: [],
      failedRow: makeFailedRow('NOT_FOUND', specimenNo, 'LIS 二次绑定', '无可用病例/台次候选'),
    };
  }
  const distinct = new Map<string, BindingCandidate>();
  for (const candidate of candidates) {
    const key = `${candidate.caseNo}::${candidate.orNo}`;
    if (!distinct.has(key)) {
      distinct.set(key, candidate);
    }
  }
  const unique = [...distinct.values()];
  if (unique.length > 1) {
    return {
      status: 'ambiguous',
      specimenNo,
      caseNo: '',
      orNo: '',
      candidates: unique,
      failedRow: makeFailedRow(
        'BINDING_AMBIGUOUS',
        specimenNo,
        'LIS 二次绑定',
        `标本对应 ${unique.length} 组病例/台次，转人工确认`
      ),
    };
  }
  const only = unique[0] as BindingCandidate;
  return {
    status: 'bound',
    specimenNo,
    caseNo: only.caseNo,
    orNo: only.orNo,
    candidates: [only],
  };
}
