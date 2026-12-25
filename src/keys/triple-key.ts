/**
 * 批次三元键：批次号 + 灭菌器编号 + 灭菌日期。
 *
 * 为什么不是一个批号字符串：院内台账上「同号不同炉」（换了灭菌器但批号没换）
 * 与「同炉不同号」（同一台灭菌器一天多炉、批号流水）都真实存在。只比批号字符串
 * 会把不同批次并成一个，召回面凭空扩大；比对了三元键仍然不同，才是真的不同批。
 *
 * 机制同构说明（源产品 → 本产品）：源产品用 `Identifier{system,value}` 把一个业务对象
 * 绑定到外部系统（`packages/dosespot-core/src/pharmacy-utils.ts`）。本产品把批次
 * 绑定到「批号 + 炉号 + 日期」这一组复合标识，绑定不唯一时报歧义而不是挑一个。
 */

import {
  DEFAULT_NORMALIZE_POLICY,
  normalizeDate,
  normalizeLotNo,
  normalizeSterilizerId,
  type NormalizePolicy,
} from './normalize.js';

export type BatchTripleKey = {
  /** 归一化后的批号，形态 `前缀-YYYYMMDD-序号`。 */
  lotNo: string;
  /** 归一化后的灭菌器编号。 */
  sterilizerId: string;
  /** 灭菌日期，ISO `YYYY-MM-DD`。 */
  sterilizeDate: string;
};

export const TRIPLE_KEY_COMPONENTS = ['lot_no', 'sterilizer_id', 'sterilize_date'] as const;
export type TripleKeyComponent = (typeof TRIPLE_KEY_COMPONENTS)[number];

export type TripleKeyInput = {
  lotNo?: string | undefined;
  sterilizerId?: string | undefined;
  sterilizeDate?: string | undefined;
  policy?: NormalizePolicy | undefined;
};

export type TripleKeyResult = {
  key?: BatchTripleKey;
  /** 缺了哪些分量（用于 `KEY_INCOMPLETE` 缺项提示）。 */
  missing: TripleKeyComponent[];
  /** 各分量的归一化错误说明。 */
  errors: string[];
};

export function makeTripleKey(input: TripleKeyInput): TripleKeyResult {
  const policy = input.policy ?? DEFAULT_NORMALIZE_POLICY;
  const missing: TripleKeyComponent[] = [];
  const errors: string[] = [];

  const rawLot = (input.lotNo ?? '').trim();
  const rawSterilizer = (input.sterilizerId ?? '').trim();
  const rawDate = (input.sterilizeDate ?? '').trim();

  if (rawLot.length === 0) {
    missing.push('lot_no');
  }
  if (rawSterilizer.length === 0) {
    missing.push('sterilizer_id');
  }
  if (rawDate.length === 0) {
    missing.push('sterilize_date');
  }
  if (missing.length > 0) {
    return { missing, errors };
  }

  const lot = normalizeLotNo(rawLot, policy);
  if (lot.error) {
    errors.push(lot.error);
  }
  const sterilizer = normalizeSterilizerId(rawSterilizer);
  if (sterilizer.normalized.length === 0) {
    errors.push('INVALID_STERILIZER_ID: 灭菌器编号归一化后为空');
  }
  const date = normalizeDate(rawDate);
  if (date.error || !date.iso) {
    errors.push(date.error ?? `${'INVALID_DATE'}: 日期归一化失败`);
  }

  if (errors.length > 0) {
    return { missing, errors };
  }

  return {
    key: {
      lotNo: lot.normalized,
      sterilizerId: sterilizer.normalized,
      sterilizeDate: date.iso as string,
    },
    missing,
    errors,
  };
}

/** 三元键相等判定：只比较归一化后的三个分量。 */
export function tripleKeyEquals(a: BatchTripleKey, b: BatchTripleKey): boolean {
  return (
    a.lotNo === b.lotNo &&
    a.sterilizerId === b.sterilizerId &&
    a.sterilizeDate === b.sterilizeDate
  );
}

/** 三元键的可读串，用于日志、审计与去重键。 */
export function tripleKeyString(key: BatchTripleKey): string {
  return `${key.lotNo}|${key.sterilizerId}|${key.sterilizeDate}`;
}

/** 基数检查的一条领用候选（带原文锚点定位信息）。 */
export type CardinalityCandidate = {
  key: BatchTripleKey;
  orNo: string;
  sourceFile?: string;
  lineNo?: number;
};

export type CardinalityResult = {
  verdict: 'unique' | 'ambiguous';
  reasonCode: '' | 'CARDINALITY_ONE_OR_MANY_LOTS' | 'CARDINALITY_ONE_LOT_MANY_OR';
  candidates: CardinalityCandidate[];
};

/**
 * 基数检查（R7 的执行点）：
 * - 单台次领用批次基数 > 1 → 只列候选不判定；
 * - 单批次领用台次基数 > 1 → 只列候选不判定。
 *
 * 注意：本检查是「拒判」而非「否定」——歧义时返回 ambiguous 与候选清单，
 * 由护士长逐条确认，绝不从中挑一个当成已关联。
 */
export function checkCardinality(
  candidates: CardinalityCandidate[],
  target: { orNo: string; key: BatchTripleKey }
): CardinalityResult {
  const distinctLots = new Map<string, CardinalityCandidate>();
  for (const candidate of candidates) {
    if (candidate.orNo !== target.orNo) {
      continue;
    }
    const k = tripleKeyString(candidate.key);
    if (!distinctLots.has(k)) {
      distinctLots.set(k, candidate);
    }
  }
  if (distinctLots.size > 1) {
    return {
      verdict: 'ambiguous',
      reasonCode: 'CARDINALITY_ONE_OR_MANY_LOTS',
      candidates: [...distinctLots.values()],
    };
  }
  const matchedKey = tripleKeyString(target.key);
  const distinctOrs = new Map<string, CardinalityCandidate>();
  for (const candidate of candidates) {
    if (tripleKeyString(candidate.key) === matchedKey && candidate.orNo.length > 0) {
      if (!distinctOrs.has(candidate.orNo)) {
        distinctOrs.set(candidate.orNo, candidate);
      }
    }
  }
  if (distinctOrs.size > 1) {
    return {
      verdict: 'ambiguous',
      reasonCode: 'CARDINALITY_ONE_LOT_MANY_OR',
      candidates: [...distinctOrs.values()],
    };
  }
  return { verdict: 'unique', reasonCode: '', candidates: [] };
}
