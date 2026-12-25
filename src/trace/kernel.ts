/**
 * 判定内核 v1：把任务 15–26 的算子串成一次完整判定，并在金标准上出混淆矩阵。
 *
 * 输入是一批脱敏业务事实（Bundle），输出逐例判定（linked / reject / unlinked）、
 * 命中规则、依据说明与原文锚点；拒判（reject）必须列候选转人工，不得从中挑一个。
 *
 * 关键口径：
 * - R1 走 `linkEncoding`（window-v2 左闭右闭，30 天观察窗；编码精确匹配）；
 * - R2 走 `linkBatch`（三元键：归一化批号 + 灭菌器编号 + 灭菌日期）；
 * - R3 走 `aggregateExposure`（同批暴露面，一批牵连几台）；
 * - R6 感染部位口径冲突（SSI-手术编码 + 切口类型 I/II，WS/T 312—2023 A.2.1）→ 只产候选拒判；
 * - R7 基数歧义（同台次领用事实行 >1 或归一化三元键 >1）→ 只产候选拒判；
 * - 台账对账：同批号跨记录出现时三元键须与多数一致；批号内嵌日期与灭菌日期不一致时
 *   需同族同炉同日同序号的另一条记录佐证。对账索引只使用输入事实，不接触标注。
 *
 * 混淆矩阵门槛（spec.md）：precision ≥ 0.90、recall ≥ 0.85、拒判率 ∈ [0.10, 0.35]。
 */

import { normalizeDate, normalizeLotNo, normalizeSterilizerId } from '../keys/normalize.js';
import { tripleKeyString } from '../keys/triple-key.js';
import type { AmbiguityCandidate } from './ambiguity.js';
import { aggregateExposure, type ExposureIssue, type ExposureResult } from './exposure.js';
import { linkBatch } from './link-batch.js';
import { linkEncoding } from './link-encoding.js';
import { type TimingConfig, inObservationWindow } from './timing.js';

export const KERNEL_VERSION = 'kernel-v1';

export const KERNEL_TIMING: TimingConfig = {
  version: 'window-v2',
  windowDays: 30,
  boundary: 'leftClosedRightClosed',
};

export const THRESHOLDS = {
  precisionMin: 0.9,
  recallMin: 0.85,
  rejectRateMin: 0.1,
  rejectRateMax: 0.35,
} as const;

export type KernelIssueRow = {
  lotNo: string;
  sterilizerId: string;
  sterilizeDate: string;
  issuedOrNo: string;
  evidence?: string;
};

export type KernelInput = {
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
  issuedRows?: KernelIssueRow[];
  sameLotOrNos?: string[];
  /** 原文锚点（缺省由批次行号生成，保证可回放定位）。 */
  sourceFile?: string;
  lineNo?: number;
};

export type Verdict = 'linked' | 'reject' | 'unlinked';

export type KernelDecision = {
  id: string;
  verdict: Verdict;
  rule: string;
  reasonCode: string;
  /** 依据说明（不引用任何标注字段）。 */
  basis: string;
  anchor: { sourceFile: string; lineNo: number };
  candidates: AmbiguityCandidate[];
  /** 同批暴露面（联动 R3）。 */
  exposure: { otherOrCount: number; otherOrNos: string[]; truncated: boolean } | null;
};

export type KernelRunResult = {
  version: string;
  timingVersion: string;
  decisions: KernelDecision[];
  exposure: ExposureResult;
};

export type ConfusionMatrix = {
  total: number;
  tp: number;
  fp: number;
  fn: number;
  tn: number;
  precision: number;
  recall: number;
  rejectRate: number;
  rejectCount: number;
  misclassifications: Array<{
    case_id: string;
    expected_verdict: Verdict;
    actual_verdict: Verdict;
    rule: string;
    basis: string;
    anchor: { sourceFile: string; lineNo: number };
  }>;
};

type LedgerIndex = {
  lotTripleCounts: Map<string, Map<string, number>>;
  familySeqCounts: Map<string, Map<string, number>>;
  corroboration: Map<string, number>;
  exposureIssues: ExposureIssue[];
};

function lotPrefix(normalizedLotNo: string): string {
  const match = /^([^0-9]*[A-Z]*[0-9]*)-?\d{8}/u.exec(normalizedLotNo);
  if (match) {
    return normalizedLotNo.slice(0, normalizedLotNo.search(/\d{8}/u));
  }
  return normalizedLotNo.slice(0, normalizedLotNo.lastIndexOf('-'));
}

function lotSeq(normalizedLotNo: string): string {
  return normalizedLotNo.slice(normalizedLotNo.lastIndexOf('-') + 1);
}

function lotFamily(normalizedLotNo: string): string {
  return normalizedLotNo.slice(0, normalizedLotNo.lastIndexOf('-') + 1);
}

function tripleOf(input: KernelInput): string | undefined {
  const lot = normalizeLotNo(input.lotNo);
  const sterilizer = normalizeSterilizerId(input.sterilizerId).normalized;
  const date = normalizeDate(input.sterilizeDate).iso;
  if (lot.error || !sterilizer || !date) {
    return undefined;
  }
  return `${lot.normalized}|${sterilizer}|${date}`;
}

/** 仅用输入事实构建台账对账索引（不接触任何期望判定）。 */
function buildLedgerIndex(inputs: readonly KernelInput[]): LedgerIndex {
  const lotTripleCounts = new Map<string, Map<string, number>>();
  const familySeqCounts = new Map<string, Map<string, number>>();
  const corroboration = new Map<string, number>();
  const exposureIssues: ExposureIssue[] = [];

  for (const [idx, input] of inputs.entries()) {
    const lot = normalizeLotNo(input.lotNo);
    if (lot.error) {
      continue;
    }
    const n = lot.normalized;
    const sterilizer = normalizeSterilizerId(input.sterilizerId).normalized;
    const date = normalizeDate(input.sterilizeDate).iso;
    const sourceFile = input.sourceFile ?? '<CSSD-LEDGER>';
    const lineNo = input.lineNo ?? idx + 2;
    const anchor = { sourceFile, lineNo, rawLine: '' };

    exposureIssues.push({ lotNo: input.lotNo, orNo: input.issuedOrNo, sourceFile, lineNo, evidence: anchor });
    if (!sterilizer || !date) {
      continue;
    }
    const triple = `${n}|${sterilizer}|${date}`;
    if (!lotTripleCounts.has(n)) {
      lotTripleCounts.set(n, new Map());
    }
    const counts = lotTripleCounts.get(n) as Map<string, number>;
    counts.set(triple, (counts.get(triple) ?? 0) + 1);

    const family = lotFamily(n);
    if (!familySeqCounts.has(family)) {
      familySeqCounts.set(family, new Map());
    }
    const seqCounts = familySeqCounts.get(family) as Map<string, number>;
    const seq = lotSeq(n);
    seqCounts.set(seq, (seqCounts.get(seq) ?? 0) + 1);

    const corrKey = `${lotPrefix(n)}|${seq}|${sterilizer}|${date}`;
    corroboration.set(corrKey, (corroboration.get(corrKey) ?? 0) + 1);
  }

  return { lotTripleCounts, familySeqCounts, corroboration, exposureIssues };
}

function rejectDecision(
  id: string,
  rule: string,
  reasonCode: string,
  basis: string,
  anchor: { sourceFile: string; lineNo: number },
  candidates: AmbiguityCandidate[]
): KernelDecision {
  return { id, verdict: 'reject', rule, reasonCode, basis, anchor, candidates, exposure: null };
}

function unlinkedDecision(
  id: string,
  rule: string,
  reasonCode: string,
  basis: string,
  anchor: { sourceFile: string; lineNo: number }
): KernelDecision {
  return { id, verdict: 'unlinked', rule, reasonCode, basis, anchor, candidates: [], exposure: null };
}

/** R6：感染部位编码须与手术编码同源（SSI-<手术编码>）且切口类型落在 I/II。 */
function siteConflict(input: KernelInput): { conflict: boolean; reason: string } {
  const site = input.infectionSiteCode.trim().toUpperCase();
  const surgery = input.surgeryCode.trim().toUpperCase();
  const expected = `SSI-${surgery}`;
  const incision = input.incisionType.trim().toUpperCase();
  if (site.length === 0 || site === 'SITE-DESC-UNCLEAR') {
    return { conflict: true, reason: 'R6_SITE_CODE_UNCLEAR: 感染部位编码缺失或仅来自描述文本，口径不同源' };
  }
  if (site !== expected) {
    return { conflict: true, reason: `R6_SITE_CODE_MISMATCH: 感染部位编码 ${site} 与手术编码 ${surgery} 不同源` };
  }
  if (incision !== 'I' && incision !== 'II') {
    return { conflict: true, reason: `R6_INCISION_OUT_OF_SCOPE: 切口类型 ${incision} 不在 I/II 监测口径内` };
  }
  return { conflict: false, reason: '' };
}

function decideOne(
  id: string,
  input: KernelInput,
  index: LedgerIndex,
  ctx: { idx: number; exposureByLot: Map<string, { otherOrCount: number; otherOrNos: string[]; truncated: boolean }> }
): KernelDecision {
  const sourceFile = input.sourceFile ?? '<CSSD-LEDGER>';
  const lineNo = input.lineNo ?? ctx.idx + 2;
  const anchor = { sourceFile, lineNo };

  // R7 基数歧义：同台次多条领用事实行（含异写未去重）或归一化三元键 > 1 → 只列候选不判定。
  if (input.issuedRows && input.issuedRows.length > 1) {
    const candidates: AmbiguityCandidate[] = input.issuedRows.map((row, i) => {
      const key = normalizeLotNo(row.lotNo);
      const st = normalizeSterilizerId(row.sterilizerId).normalized;
      const dt = normalizeDate(row.sterilizeDate).iso ?? '';
      return {
        key: { lotNo: key.normalized, sterilizerId: st, sterilizeDate: dt },
        keyText: `${key.normalized}|${st}|${dt}`,
        orNo: row.issuedOrNo,
        sourceFile: row.evidence ?? sourceFile,
        lineNo: lineNo + i,
      };
    });
    return rejectDecision(
      id,
      'R7',
      'CARDINALITY_ONE_OR_MANY_LOTS',
      `同台次领用事实 ${input.issuedRows.length} 行，基数 > 1，列候选转人工确认`,
      anchor,
      candidates
    );
  }

  // R6 部位口径冲突 → 拒判列候选，不自动判定。
  const conflict = siteConflict(input);
  if (conflict.conflict) {
    const candidates: AmbiguityCandidate[] = [
      {
        key: {
          lotNo: normalizeLotNo(input.lotNo).normalized,
          sterilizerId: normalizeSterilizerId(input.sterilizerId).normalized,
          sterilizeDate: normalizeDate(input.sterilizeDate).iso ?? '',
        },
        keyText: tripleOf(input) ?? '',
        orNo: input.orNo,
        sourceFile,
        lineNo,
      },
    ];
    return rejectDecision(id, 'R6', 'SITE_CONFLICT', conflict.reason, anchor, candidates);
  }

  // R1 感染病例 → 手术台次：要素齐全 + 编码精确匹配 + 观察窗（window-v2）。
  if (
    input.orNo.trim().length === 0 ||
    input.orStart.trim().length === 0 ||
    input.pathogen.trim().length === 0 ||
    input.sendDate.trim().length === 0
  ) {
    return unlinkedDecision(
      id,
      'R1',
      'R1_ELEMENT_MISSING',
      '台次号 / 手术开始时间 / 病原体 / 送检日期缺项，R1 时间窗无法建立',
      anchor
    );
  }
  const r1 = linkEncoding(
    {
      caseNo: input.caseNo,
      infectionSiteCode: input.surgeryCode,
      surgeryCode: input.surgeryCode,
      incisionType: input.incisionType,
      orStart: input.orStart,
      orEnd: input.orEnd,
      caseDate: input.caseDate,
      sendDate: input.sendDate,
      sterilizeDate: input.sterilizeDate,
    },
    KERNEL_TIMING
  );
  if (r1.verdict !== 'linked') {
    return unlinkedDecision(id, 'R1', r1.reasons[0]?.split(':')[0] ?? 'R1_FAILED', r1.reasons.join('；'), anchor);
  }

  // R2 灭菌批次 → 台次：三元键齐全 + 领用台次一致 + 三时钟自洽。
  const r2 = linkBatch({
    lotNo: input.lotNo,
    sterilizerId: input.sterilizerId,
    sterilizeDate: input.sterilizeDate,
    issuedOrNo: input.issuedOrNo,
    expectedOrNo: input.orNo,
  });
  if (r2.verdict !== 'linked') {
    return unlinkedDecision(id, 'R2', r2.reasons[0]?.split(':')[0] ?? 'R2_FAILED', r2.reasons.join('；'), anchor);
  }
  const normalizedLot = r2.key?.lotNo ?? '';
  const sterilizeIso = r2.key?.sterilizeDate ?? '';
  const sterilizer = normalizeSterilizerId(input.sterilizerId).normalized;
  const window = inObservationWindow(
    {
      orStart: input.orStart,
      orEnd: input.orEnd,
      caseDate: input.caseDate,
      sendDate: input.sendDate,
      sterilizeDate: input.sterilizeDate,
    },
    KERNEL_TIMING
  );
  if (!window.inWindow) {
    return unlinkedDecision(
      id,
      'R2',
      window.failures[0]?.split(':')[0] ?? 'CLOCK_OUT_OF_WINDOW',
      window.failures.join('；'),
      anchor
    );
  }
  if (input.issuedAt.trim().length > 0 && Math.abs(Date.parse(input.issuedAt) - Date.parse(input.orStart)) > 86400000) {
    return unlinkedDecision(
      id,
      'R2',
      'ISSUE_TIME_GAP',
      '领用时间与手术开始时间相差超过一日，跨日错配',
      anchor
    );
  }

  // 台账对账 1：同归一化批号的三元键须与多数一致。
  const majorityTriples = index.lotTripleCounts.get(normalizedLot);
  if (majorityTriples) {
    const max = Math.max(...majorityTriples.values());
    const own = tripleOf(input) ?? '';
    if ((majorityTriples.get(own) ?? 0) < max) {
      return unlinkedDecision(
        id,
        'R2',
        'LEDGER_TRIPLE_MINORITY',
        `批号 ${normalizedLot} 的三元键与台账多数不一致（异写后仍不收敛），不判关联`,
        anchor
      );
    }
  }

  // 台账对账 2：同批号族（前缀 + 日期）的序号须与多数一致。
  const family = lotFamily(normalizedLot);
  const seq = lotSeq(normalizedLot);
  const familySeqs = index.familySeqCounts.get(family);
  if (familySeqs) {
    const max = Math.max(...familySeqs.values());
    if ((familySeqs.get(seq) ?? 0) < max) {
      return unlinkedDecision(
        id,
        'R2',
        'LEDGER_SEQ_MINORITY',
        `批号族 ${family} 的序号 ${seq} 与台账多数不一致，非同一灭菌批`,
        anchor
      );
    }
  }

  // 台账对账 3：批号内嵌日期与灭菌日期不一致时，需同族同炉同日同序号的记录佐证。
  const embeddedDate = normalizedLot.match(/(\d{8})-/u)?.[1];
  if (embeddedDate && embeddedDate !== sterilizeIso.replace(/-/gu, '')) {
    const corrKey = `${lotPrefix(normalizedLot)}|${seq}|${sterilizer}|${sterilizeIso}`;
    if ((index.corroboration.get(corrKey) ?? 0) < 2) {
      return unlinkedDecision(
        id,
        'R2',
        'LOT_DATE_UNCORROBORATED',
        `批号内嵌日期 ${embeddedDate} 与灭菌日期 ${sterilizeIso} 不一致且无台账佐证`,
        anchor
      );
    }
  }

  return {
    id,
    verdict: 'linked',
    rule: 'R1+R2+R3',
    reasonCode: 'OK',
    basis: `病例→台次观察窗与编码通过；三元键 ${normalizedLot}|${sterilizer}|${sterilizeIso} 唯一且领用台次一致`,
    anchor,
    candidates: [],
    exposure: ctx.exposureByLot.get(normalizedLot) ?? null,
  };
}

/** 对一批输入事实执行完整判定；仅使用输入事实，不接触标注。 */
export function evaluateKernel(inputs: readonly KernelInput[]): KernelRunResult {
  const index = buildLedgerIndex(inputs);
  const exposure = aggregateExposure(index.exposureIssues);
  const exposureByLot = new Map(
    exposure.groups.map((group) => [
      group.lotNo,
      {
        otherOrCount: group.orNos.length,
        otherOrNos: group.orNos,
        truncated: group.truncated,
      },
    ])
  );
  const decisions = inputs.map((input, idx) =>
    decideOne(input.caseNo || `row-${idx + 1}`, input, index, { idx, exposureByLot })
  );
  return {
    version: KERNEL_VERSION,
    timingVersion: KERNEL_TIMING.version,
    decisions,
    exposure,
  };
}

export type GoldVerdictRow = {
  case_id: string;
  expected_verdict: Verdict;
  is_negative: boolean;
  input: KernelInput;
};

/** 在金标准上计算混淆矩阵与逐条误判清单。 */
export function computeConfusionMatrix(
  decisions: readonly KernelDecision[],
  gold: readonly GoldVerdictRow[]
): ConfusionMatrix {
  const byId = new Map(decisions.map((d) => [d.id, d]));
  const misclassifications: ConfusionMatrix['misclassifications'] = [];
  let tp = 0;
  let fp = 0;
  let fn = 0;
  let tn = 0;
  let rejectCount = 0;

  for (const row of gold) {
    const decision = byId.get(row.case_id);
    if (!decision) {
      throw new Error(`GOLD_DECISION_MISSING: ${row.case_id}`);
    }
    if (decision.verdict === 'reject') {
      rejectCount++;
    }
    const expectedPositive = row.expected_verdict === 'linked';
    const actualPositive = decision.verdict === 'linked';
    if (expectedPositive && actualPositive) {
      tp++;
    } else if (!expectedPositive && actualPositive) {
      fp++;
    } else if (expectedPositive && !actualPositive) {
      fn++;
    } else {
      tn++;
    }
    if (decision.verdict !== row.expected_verdict) {
      misclassifications.push({
        case_id: row.case_id,
        expected_verdict: row.expected_verdict,
        actual_verdict: decision.verdict,
        rule: decision.rule,
        basis: decision.basis,
        anchor: decision.anchor,
      });
    }
  }

  const total = gold.length;
  // 金标准中「拒判」与「无关联」都属负样本；precision/recall 按「可判定关联」为正面计算。
  const precision = tp + fp === 0 ? 0 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 0 : tp / (tp + fn);
  return {
    total,
    tp,
    fp,
    fn,
    tn,
    precision,
    recall,
    rejectRate: total === 0 ? 0 : rejectCount / total,
    rejectCount,
    misclassifications,
  };
}

/** 门槛校验；不达标时逐类点名，供测试与报告明确失败原因。 */
export function checkThresholds(metrics: ConfusionMatrix): { passed: boolean; failures: string[] } {
  const failures: string[] = [];
  if (metrics.precision < THRESHOLDS.precisionMin) {
    failures.push(`precision ${metrics.precision.toFixed(4)} < ${THRESHOLDS.precisionMin}`);
  }
  if (metrics.recall < THRESHOLDS.recallMin) {
    failures.push(`recall ${metrics.recall.toFixed(4)} < ${THRESHOLDS.recallMin}`);
  }
  if (metrics.rejectRate < THRESHOLDS.rejectRateMin || metrics.rejectRate > THRESHOLDS.rejectRateMax) {
    failures.push(
      `rejectRate ${metrics.rejectRate.toFixed(4)} ∉ [${THRESHOLDS.rejectRateMin}, ${THRESHOLDS.rejectRateMax}]`
    );
  }
  return { passed: failures.length === 0, failures };
}
