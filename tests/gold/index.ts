/**
 * 金标准夹具加载器与完整性校验。
 *
 * 这是判定类任务唯一允许的准确率依据：70 例人工标注、负样本 40/70 = 57%。
 * 任何加载时校验失败都直接抛错，不允许「跳过坏用例继续算指标」。
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import casesData from './cases.json' with { type: 'json' };

export const GOLD_VERSION = 'gold-70-v1';
export const EXPECTED_TOTAL = 70;
export const EXPECTED_NEGATIVE = 40;
export const EXPECTED_POSITIVE = 30;

export const NEGATIVE_CATEGORY_COUNTS = {
  pathogen_missing: 8,
  lot_or_mismatch: 8,
  lot_alias: 8,
  one_or_many_lots: 6,
  site_conflict: 6,
  or_missing: 4,
} as const;

export type GoldCategory = 'positive' | keyof typeof NEGATIVE_CATEGORY_COUNTS;
export type ExpectedVerdict = 'linked' | 'reject' | 'unlinked';

export type GoldIssueRow = {
  lotNo: string;
  sterilizerId: string;
  sterilizeDate: string;
  issuedOrNo: string;
  evidence?: string;
};

export type GoldInput = {
  caseNo: string;
  caseDate: string;
  infectionSiteCode: string;
  surgeryCode: string;
  incisionType: string;
  orNo: string;
  orStart: string;
  orEnd: string;
  specimenNo: string;
  pathogen: string;
  sendDate: string;
  siteDesc: string;
  lotNo: string;
  sterilizerId: string;
  sterilizeDate: string;
  issuedOrNo: string;
  issuedAt: string;
  issuedRows?: GoldIssueRow[];
  sameLotOrNos?: string[];
};

export type GoldCase = {
  case_id: string;
  category: GoldCategory;
  input: GoldInput;
  expected_verdict: ExpectedVerdict;
  expected_basis: string;
  is_negative: boolean;
  source: string;
};

const REQUIRED_FIELDS = [
  'case_id',
  'input',
  'expected_verdict',
  'expected_basis',
  'is_negative',
  'source',
] as const;

/** 校验并加载金标准夹具；返回按 case_id 升序的冻结副本。 */
export function loadGoldCases(): readonly GoldCase[] {
  const cases = casesData as GoldCase[];
  const problems: string[] = [];
  const ids = new Set<string>();

  if (cases.length !== EXPECTED_TOTAL) {
    problems.push(`总数应为 ${EXPECTED_TOTAL}，实际 ${cases.length}`);
  }

  const categoryCounts = new Map<GoldCategory, number>();
  for (const item of cases) {
    for (const field of REQUIRED_FIELDS) {
      if ((item as unknown as Record<string, unknown>)[field] === undefined) {
        problems.push(`${item.case_id ?? '?'} 缺字段 ${field}`);
      }
    }
    if (typeof item.case_id !== 'string' || !/^GLD-[0-9]{3}$/u.test(item.case_id)) {
      problems.push(`case_id 形态非法：${String(item.case_id)}`);
    }
    if (ids.has(item.case_id)) {
      problems.push(`case_id 重复：${item.case_id}`);
    }
    ids.add(item.case_id);

    if (item.expected_basis.trim().length === 0 || item.source.trim().length === 0) {
      problems.push(`${item.case_id} 依据或来源为空`);
    }
    if (
      item.expected_verdict !== 'linked' &&
      item.expected_verdict !== 'reject' &&
      item.expected_verdict !== 'unlinked'
    ) {
      problems.push(`${item.case_id} expected_verdict 非法：${String(item.expected_verdict)}`);
    }
    if (item.is_negative !== (item.expected_verdict !== 'linked')) {
      problems.push(`${item.case_id} is_negative 与 expected_verdict 不一致`);
    }
    if (item.input === undefined || item.input.caseNo === undefined) {
      problems.push(`${item.case_id} input 缺 caseNo`);
    }
    categoryCounts.set(item.category, (categoryCounts.get(item.category) ?? 0) + 1);
  }

  const negativeCount = cases.filter((item) => item.is_negative).length;
  if (negativeCount !== EXPECTED_NEGATIVE) {
    problems.push(`负样本应为 ${EXPECTED_NEGATIVE}，实际 ${negativeCount}`);
  }
  if (negativeCount / cases.length < 0.5) {
    problems.push(`负样本比例应 ≥ 50%，实际 ${(negativeCount / cases.length).toFixed(3)}`);
  }
  if ((categoryCounts.get('positive') ?? 0) !== EXPECTED_POSITIVE) {
    problems.push(`正样本应为 ${EXPECTED_POSITIVE}，实际 ${categoryCounts.get('positive') ?? 0}`);
  }
  for (const [category, expected] of Object.entries(NEGATIVE_CATEGORY_COUNTS)) {
    const actual = categoryCounts.get(category as GoldCategory) ?? 0;
    if (actual !== expected) {
      problems.push(`负样本类别 ${category} 应为 ${expected}，实际 ${actual}`);
    }
  }

  if (problems.length > 0) {
    throw new Error(`金标准夹具校验失败：\n${problems.join('\n')}`);
  }
  return Object.freeze([...cases].sort((a, b) => (a.case_id < b.case_id ? -1 : 1)));
}

export function goldFixturePath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), 'cases.json');
}
