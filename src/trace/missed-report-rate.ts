/**
 * R5 漏报率自检与日报指标（WS/T 312—2023 §6.2.2 公式 (1)）。
 *
 * 原文口径（`domain/corpus/records/wst312_2023_医院感染监测标准.txt` 第 43 行）：
 *   漏报率 =（指定时间段内实际发生医院感染病例数 − 同期报告的医院感染病例数）
 *            / 同期实际发生医院感染病例总数 × 100%
 *
 * 两个集合的来源：
 * - 实际发生集：LIS 微生物结果变更订阅（阳性结果对应的病例号，带证据锚点）；
 * - 已报告集：本产品的上报记录，**只有回执号落库**才算已报告（避免「发了没回执」被算成已报）。
 *
 * 分母为 0 时返回「不可计算」而非 0，避免日报出现假零。
 */

export const MISSED_REPORT_FORMULA = 'WS/T 312—2023 §6.2.2 (1)';

/** LIS 微生物结果变更订阅事件（实际发生集的来源）。 */
export type LisMicrobiologyChange = {
  caseNo: string;
  specimenNo: string;
  pathogen: string;
  changedAt: string;
  sourceFile?: string;
  lineNo?: number;
};

/** 本产品上报记录（已报告集的来源；回执号落库才算已报告）。 */
export type ReportReceipt = {
  caseNo: string;
  receiptNo: string;
  reportedAt: string;
};

export type MissedReportRate = {
  formula: string;
  computable: boolean;
  /** 分母（实际发生病例数）。 */
  actualCount: number;
  /** 已报告病例数（实际发生集 ∩ 已报告集）。 */
  reportedCount: number;
  /** 分子（实际发生集 − 已报告集）。 */
  missedCount: number;
  /** 0..1；分母为 0 时为 null。 */
  rate: number | null;
  /** 百分比字符串；分母为 0 时为「不可计算」。 */
  percent: string;
  missedCaseNos: string[];
  reportedCaseNos: string[];
  /** 不可计算时的原因（分母为 0）。 */
  reason: string;
};

/** 从 LIS 微生物结果变更订阅提取实际发生病例集合（按病例号去重）。 */
export function actualOccurrencesFromLis(changes: LisMicrobiologyChange[]): Set<string> {
  const set = new Set<string>();
  for (const change of changes) {
    const caseNo = change.caseNo.trim();
    if (caseNo.length > 0 && change.pathogen.trim().length > 0) {
      set.add(caseNo);
    }
  }
  return set;
}

/** 从上报记录提取已报告病例集合：仅接受回执号已落库的记录。 */
export function reportedOccurrencesFromReceipts(receipts: ReportReceipt[]): Set<string> {
  const set = new Set<string>();
  for (const receipt of receipts) {
    const caseNo = receipt.caseNo.trim();
    if (caseNo.length > 0 && receipt.receiptNo.trim().length > 0) {
      set.add(caseNo);
    }
  }
  return set;
}

/** 集合运算 (实际发生集 − 已报告集) / 实际发生集；分母为 0 返回「不可计算」。 */
export function computeMissedReportRate(
  actual: Iterable<string>,
  reported: Iterable<string>
): MissedReportRate {
  const actualSet = new Set([...actual].map((v) => v.trim()).filter((v) => v.length > 0));
  const reportedSet = new Set([...reported].map((v) => v.trim()).filter((v) => v.length > 0));
  const reportedInActual = [...actualSet].filter((v) => reportedSet.has(v)).sort();
  const missed = [...actualSet].filter((v) => !reportedSet.has(v)).sort();
  const actualCount = actualSet.size;

  if (actualCount === 0) {
    return {
      formula: MISSED_REPORT_FORMULA,
      computable: false,
      actualCount: 0,
      reportedCount: 0,
      missedCount: 0,
      rate: null,
      percent: '不可计算',
      missedCaseNos: [],
      reportedCaseNos: [],
      reason: 'ZERO_DENOMINATOR: 指定时间段内无实际发生医院感染病例，分母为 0，不可计算漏报率',
    };
  }

  const rate = missed.length / actualCount;
  return {
    formula: MISSED_REPORT_FORMULA,
    computable: true,
    actualCount,
    reportedCount: reportedInActual.length,
    missedCount: missed.length,
    rate,
    percent: `${(rate * 100).toFixed(2)}%`,
    missedCaseNos: missed,
    reportedCaseNos: reportedInActual,
    reason: '',
  };
}

/** 日报头条指标：由 LIS 变更订阅 + 上报回执记录直接算出。 */
export function computeDailyMissedReportMetrics(input: {
  lisChanges: LisMicrobiologyChange[];
  reportReceipts: ReportReceipt[];
}): MissedReportRate {
  return computeMissedReportRate(
    actualOccurrencesFromLis(input.lisChanges),
    reportedOccurrencesFromReceipts(input.reportReceipts)
  );
}
