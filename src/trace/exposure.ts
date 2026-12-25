/**
 * R3 同批暴露面聚合与去重（「同批另涉 M 台」与召回核查清单的底稿）。
 *
 * 依据同 R2：按归一化 lot_no 分组 → 聚合其全部领用台次 → 去重台次集合。
 * 去重口径：同一台次经多条领用记录命中同一批次时只计一次，但保留多条领用证据
 * （每条证据都能点回台账原文行，便于事后解释为什么这个台次在召回面上）。
 * 规模上限保护：单批次领用记录超过阈值时只聚合前 N 条并标「已截断」，
 * 同时给出被截断的条数，不静默丢。
 */

import type { EvidenceAnchor } from '../keys/evidence.js';
import { normalizeLotNo, type NormalizePolicy } from '../keys/normalize.js';

export const DEFAULT_MAX_ISSUES_PER_LOT = 50;

export type ExposureIssue = {
  /** 归一化前的批号写法（允许七类异写）。 */
  lotNo: string;
  /** 领用台次号。 */
  orNo: string;
  sourceFile: string;
  lineNo: number;
  evidence?: EvidenceAnchor;
};

export type ExposureEvidence = {
  orNo: string;
  sourceFile: string;
  lineNo: number;
  evidence?: EvidenceAnchor;
};

export type ExposureGroup = {
  lotNo: string;
  /** 去重后的台次集合（按首次出现顺序）。 */
  orNos: string[];
  distinctOrCount: number;
  /** 组内领用记录条数（含重复领用与截断未计入的记录）。 */
  issueCount: number;
  /** 组内被聚合的领用证据（保留重复领用的全部证据行）。 */
  evidence: ExposureEvidence[];
  /** 是否因超过阈值而截断。 */
  truncated: boolean;
  /** 因截断未进入聚合的记录数。 */
  truncatedCount: number;
  threshold: number;
};

export type ExposureRejected = {
  row: ExposureIssue;
  code: string;
};

export type ExposureResult = {
  groups: ExposureGroup[];
  rejected: ExposureRejected[];
};

export type ExposureOptions = {
  maxIssuesPerLot?: number;
  policy?: NormalizePolicy | undefined;
};

/** 按归一化 lot_no 聚合全部领用台次并去重；重复领用保留证据，超限显式标已截断。 */
export function aggregateExposure(rows: ExposureIssue[], options: ExposureOptions = {}): ExposureResult {
  const threshold = Math.max(1, Math.floor(options.maxIssuesPerLot ?? DEFAULT_MAX_ISSUES_PER_LOT));
  const map = new Map<string, ExposureGroup>();
  const rejected: ExposureRejected[] = [];

  for (const row of rows) {
    const normalized = normalizeLotNo(row.lotNo, options.policy);
    if (normalized.error || normalized.normalized.length === 0) {
      rejected.push({ row, code: normalized.error ?? 'INVALID_LOT_NO' });
      continue;
    }
    const lotNo = normalized.normalized;
    let group = map.get(lotNo);
    if (!group) {
      group = {
        lotNo,
        orNos: [],
        distinctOrCount: 0,
        issueCount: 0,
        evidence: [],
        truncated: false,
        truncatedCount: 0,
        threshold,
      };
      map.set(lotNo, group);
    }
    group.issueCount++;
    if (group.evidence.length >= threshold) {
      group.truncated = true;
      group.truncatedCount++;
      continue;
    }
    const orNo = row.orNo.trim();
    if (orNo.length > 0 && !group.orNos.includes(orNo)) {
      group.orNos.push(orNo);
    }
    group.evidence.push({
      orNo,
      sourceFile: row.sourceFile,
      lineNo: row.lineNo,
      ...(row.evidence === undefined ? {} : { evidence: row.evidence }),
    });
    group.distinctOrCount = group.orNos.length;
  }

  return {
    groups: [...map.values()].sort((a, b) => (a.lotNo < b.lotNo ? -1 : a.lotNo > b.lotNo ? 1 : 0)),
    rejected,
  };
}

/**
 * 单批次召回核查摘要：给定目标台次与批号，返回「同批另涉 M 台」。
 * 批号走同一归一化口径；M 不含目标台次自身。
 */
export function summarizeBatchExposure(
  rows: ExposureIssue[],
  lotNo: string,
  targetOrNo: string,
  options: ExposureOptions = {}
): {
  lotNo: string;
  otherOrCount: number;
  otherOrNos: string[];
  truncated: boolean;
  truncatedCount: number;
  evidence: ExposureEvidence[];
} | undefined {
  const normalized = normalizeLotNo(lotNo, options.policy);
  if (normalized.error) {
    return undefined;
  }
  const result = aggregateExposure(rows, options);
  const group = result.groups.find((entry) => entry.lotNo === normalized.normalized);
  if (!group) {
    return undefined;
  }
  const otherOrNos = group.orNos.filter((orNo) => orNo !== targetOrNo);
  return {
    lotNo: group.lotNo,
    otherOrCount: otherOrNos.length,
    otherOrNos,
    truncated: group.truncated,
    truncatedCount: group.truncatedCount,
    evidence: group.evidence,
  };
}
