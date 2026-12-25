/**
 * 台次 ↔ 批次 关联判定算子（R2 最小版本）。
 *
 * 判定依据：消毒供应室的**领用记录**是批次与手术台次之间的事实来源——台账上写明
 * 「这批器械包发到了哪次台次」。本算子把该事实读成一条带原文锚点的判定结论，
 * 并把读不动的行显式判为 `rejected`（带原因码），绝不静默丢弃。
 *
 * 批次不是一个字符串：判定走的是**三元键**（批号 + 灭菌器编号 + 灭菌日期）。
 * 只比批号字符串会误并批次，召回面凭空扩大。
 *
 * 机制同构说明（源产品 → 本产品）：源产品的一次 transmit 指令沿链逐节点送达并等应用级
 * 回执（`packages/core/src/agent.ts` 的 `AgentTransmitRequest` / `ReturnAckCategory`），
 * 链上任一节点取不到就显式挂起而不是当作「没有关联」。本算子对应这条纪律：
 * 取不到的行进 `rejected` 段并带原因码，不进关联结论。
 */

import type { EvidenceAnchor } from '../keys/evidence.js';
import { normalizeLotNo, type NormalizePolicy } from '../keys/normalize.js';
import { makeTripleKey, tripleKeyString } from '../keys/triple-key.js';
import type { LedgerColumn, LedgerParseResult } from '../sources/cssd-drop.js';

export type LinkVerdict = 'linked' | 'duplicate' | 'unlinked' | 'rejected';

export type BatchLinkResult = {
  /** 手术台次号（原始形态）。 */
  orNo: string;
  /** 归一化后的批号。 */
  lotNo: string;
  /** 台账里原始的批号写法。 */
  rawLotNo: string;
  sterilizerId: string;
  sterilizeDate: string;
  verdict: LinkVerdict;
  /** 原因码或简短说明。 */
  reason: string;
  /** 证据行号（原始文件 1 基行号）。 */
  basisLine: number;
  sourceFile: string;
  evidence?: EvidenceAnchor;
};

export const REASON_INVALID_LOT_NO = 'INVALID_LOT_NO';
export const REASON_KEY_INCOMPLETE = 'KEY_INCOMPLETE';
export const REASON_DUPLICATE_KEY = 'DUPLICATE_KEY';
export const REASON_NO_OR_NO = 'NO_OR_NO';

export type R2Input = {
  lotNo: string;
  sterilizerId: string;
  sterilizeDate: string;
  issuedOrNo: string;
  expectedOrNo?: string;
};

export type R2Result = {
  verdict: 'linked' | 'unlinked' | 'rejected';
  reasons: string[];
  missing: string[];
  key?: { lotNo: string; sterilizerId: string; sterilizeDate: string };
};

/**
 * 正式 R2 算子：只走三元键（归一化批号 + 灭菌器编号 + 灭菌日期）。
 * 单靠批号字符串相等不得判为关联；缺任一分量报 KEY_INCOMPLETE 并点名缺项。
 */
export function linkBatch(input: R2Input, options: LinkOptions = {}): R2Result {
  const key = makeTripleKey({
    lotNo: input.lotNo,
    sterilizerId: input.sterilizerId,
    sterilizeDate: input.sterilizeDate,
    policy: options.policy,
  });
  if (!key.key) {
    return {
      verdict: 'rejected',
      reasons:
        key.missing.length > 0
          ? [`${REASON_KEY_INCOMPLETE}: 缺少 ${key.missing.join('、')}`]
          : key.errors,
      missing: key.missing,
    };
  }
  if (input.issuedOrNo.trim().length === 0) {
    return {
      verdict: 'unlinked',
      reasons: [`${REASON_NO_OR_NO}: 台账有领用事实但缺台次号`],
      missing: [],
      key: key.key,
    };
  }
  if (input.expectedOrNo !== undefined && input.expectedOrNo.trim().length > 0 && input.issuedOrNo !== input.expectedOrNo) {
    return {
      verdict: 'unlinked',
      reasons: ['OR_NO_MISMATCH: 领用台次与病例台次不一致'],
      missing: [],
      key: key.key,
    };
  }
  return {
    verdict: 'linked',
    reasons: ['OK: 三元键齐全且领用台次一致'],
    missing: [],
    key: key.key,
  };
}

export type LinkOptions = {
  policy?: NormalizePolicy | undefined;
};

function baseResult(
  sourceFile: string,
  basisLine: number,
  fields: Partial<Record<LedgerColumn, string>>
): BatchLinkResult {
  return {
    orNo: fields.issued_or_no ?? '',
    lotNo: '',
    rawLotNo: fields.lot_no ?? '',
    sterilizerId: fields.sterilizer_id ?? '',
    sterilizeDate: fields.sterilize_date ?? '',
    verdict: 'rejected',
    reason: '',
    basisLine,
    sourceFile,
  };
}

/**
 * 把一个投递目录里的台账解析结果转成逐行的关联判定。
 *
 * 输出顺序按（来源文件，行号）升序，保证同一份输入重复运行结果逐行一致。
 */
export function linkBatchRows(
  parse: LedgerParseResult,
  options: LinkOptions = {}
): BatchLinkResult[] {
  const results: BatchLinkResult[] = [];
  const seen = new Set<string>();

  // 解析阶段的问题（表头缺列、末行截断、字段缺失）显式落成 rejected 行。
  for (const issue of parse.issues) {
    const result = baseResult(parse.file, issue.lineNo, {});
    result.reason = `${issue.code}: ${issue.message}`;
    results.push(result);
  }

  for (const row of parse.rows) {
    const fields = row.fields;
    const rawLot = fields.lot_no ?? '';
    const orNo = fields.issued_or_no ?? '';

    const lot = normalizeLotNo(rawLot, options.policy);
    if (lot.error) {
      const result = baseResult(parse.file, row.lineNo, fields);
      result.reason = lot.error;
      result.evidence = row.evidence;
      results.push(result);
      continue;
    }

    const key = makeTripleKey({
      lotNo: rawLot,
      sterilizerId: fields.sterilizer_id,
      sterilizeDate: fields.sterilize_date,
      policy: options.policy,
    });
    if (!key.key) {
      const result = baseResult(parse.file, row.lineNo, fields);
      result.reason =
        key.missing.length > 0
          ? `${REASON_KEY_INCOMPLETE}: 缺少 ${key.missing.join('、')}`
          : key.errors.join('; ');
      result.evidence = row.evidence;
      results.push(result);
      continue;
    }

    if (orNo.length === 0) {
      const result = baseResult(parse.file, row.lineNo, fields);
      result.lotNo = key.key.lotNo;
      result.sterilizerId = key.key.sterilizerId;
      result.sterilizeDate = key.key.sterilizeDate;
      result.verdict = 'unlinked';
      result.reason = `${REASON_NO_OR_NO}: 台次号缺失，无法关联到手术台次`;
      result.evidence = row.evidence;
      results.push(result);
      continue;
    }

    const dedupeKey = `${orNo}::${tripleKeyString(key.key)}`;
    if (seen.has(dedupeKey)) {
      const result = baseResult(parse.file, row.lineNo, fields);
      result.lotNo = key.key.lotNo;
      result.sterilizerId = key.key.sterilizerId;
      result.sterilizeDate = key.key.sterilizeDate;
      result.verdict = 'duplicate';
      result.reason = `${REASON_DUPLICATE_KEY}: 同一台次与批次的重复领用记录`;
      result.evidence = row.evidence;
      results.push(result);
      continue;
    }
    seen.add(dedupeKey);

    const result = baseResult(parse.file, row.lineNo, fields);
    result.lotNo = key.key.lotNo;
    result.sterilizerId = key.key.sterilizerId;
    result.sterilizeDate = key.key.sterilizeDate;
    result.verdict = 'linked';
    result.reason = 'OK: 台次与批次三元键一致';
    result.evidence = row.evidence;
    results.push(result);
  }

  results.sort((a, b) => {
    if (a.sourceFile !== b.sourceFile) {
      return a.sourceFile < b.sourceFile ? -1 : 1;
    }
    return a.basisLine - b.basisLine;
  });

  return results;
}
