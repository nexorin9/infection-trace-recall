/**
 * R7 基数歧义拒判（列候选不判定）。
 *
 * 无官方条款，属 (经验推断)：单台次领用批次基数 > 1 或单批次领用台次基数 > 1
 * → 拒判，标「待人工确认」并列出候选。源产品的对应机制是
 * `packages/core/src/patch/index.ts` 的 applyPatch `test` 断言与 isDestructive 标记：
 * 提交前先断言，不满足就拒绝动作。
 */

import {
  checkCardinality,
  tripleKeyString,
  type BatchTripleKey,
  type CardinalityCandidate,
} from '../keys/triple-key.js';

export type AmbiguityCandidate = {
  key: BatchTripleKey;
  keyText: string;
  orNo: string;
  sourceFile: string;
  lineNo: number;
};

export type AmbiguityResult = {
  decision: 'decidable' | 'reject';
  reasonCode: string;
  /** 关联结论段：拒判时必须为空。 */
  verdicts: string[];
  /** 待人工确认候选段：拒判时非空，每条带锚点。 */
  candidates: AmbiguityCandidate[];
};

export function evaluateAmbiguity(
  candidates: CardinalityCandidate[],
  target: { orNo: string; key: BatchTripleKey }
): AmbiguityResult {
  const checked = checkCardinality(candidates, target);
  if (checked.verdict === 'unique') {
    return { decision: 'decidable', reasonCode: '', verdicts: ['linked'], candidates: [] };
  }
  return {
    decision: 'reject',
    reasonCode: checked.reasonCode,
    verdicts: [],
    candidates: checked.candidates.map((candidate) => ({
      key: candidate.key,
      keyText: tripleKeyString(candidate.key),
      orNo: candidate.orNo,
      sourceFile: candidate.sourceFile ?? '',
      lineNo: candidate.lineNo ?? 0,
    })),
  };
}
