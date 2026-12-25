/**
 * R1 感染病例 → 手术台次判定算子：编码精确匹配 ∧ 时间窗覆盖 case_date ∧ send_date 落窗内。
 *
 * 依据：`domain/corpus/records/wst312_2023_医院感染监测标准.txt` WS/T 312—2023
 * 附录 A.2.1（切口类型）、A.2.2（病原体培养标本名称与送检日期）、§6.3.5。
 * 编码只走精确匹配，不做模糊包含——相近但不等价必须走拒判候选。
 */

import { inObservationWindow, type TimingConfig } from './timing.js';

export type R1Input = {
  caseNo: string;
  infectionSiteCode: string;
  surgeryCode: string;
  incisionType: string;
  orStart: string;
  orEnd: string;
  caseDate: string;
  sendDate: string;
  sterilizeDate?: string;
};

export type R1Result = {
  verdict: 'linked' | 'unlinked' | 'reject';
  reasons: string[];
  failedSegment: 'encoding' | 'window' | 'none';
};

/** 编码精确匹配；相近但不等价返回 near-miss 供拒判候选使用。 */
export function encodingMatch(infectionSiteCode: string, surgeryCode: string, incisionType: string): {
  exact: boolean;
  nearMiss: boolean;
} {
  const a = infectionSiteCode.trim().toUpperCase();
  const b = surgeryCode.trim().toUpperCase();
  const incision = `INCISION-${incisionType.trim().toUpperCase()}`;
  const exact = a.length > 0 && (a === b || a === incision);
  const nearMiss =
    !exact &&
    a.length > 0 &&
    b.length > 0 &&
    (a.startsWith(b.slice(0, 5)) || b.startsWith(a.slice(0, 5)));
  return { exact, nearMiss };
}

export function linkEncoding(input: R1Input, config?: TimingConfig): R1Result {
  const reasons: string[] = [];
  const match = encodingMatch(input.infectionSiteCode, input.surgeryCode, input.incisionType);
  if (!match.exact) {
    reasons.push(
      match.nearMiss
        ? 'SITE_CODE_NEAR_MISS: 编码相近但不等价，转人工确认'
        : 'SITE_CODE_MISMATCH: 感染部位编码与手术部位/切口编码不精确匹配'
    );
  }
  const window = inObservationWindow(
    {
      orStart: input.orStart,
      orEnd: input.orEnd,
      caseDate: input.caseDate,
      sendDate: input.sendDate,
      sterilizeDate: input.sterilizeDate ?? '',
    },
    config
  );
  reasons.push(...window.failures);
  if (match.nearMiss) {
    return { verdict: 'reject', reasons, failedSegment: 'encoding' };
  }
  if (!match.exact || !window.inWindow) {
    return {
      verdict: 'unlinked',
      reasons,
      failedSegment: !match.exact ? 'encoding' : 'window',
    };
  }
  return { verdict: 'linked', reasons: ['OK: 编码精确匹配且感染/送检日期落在观察窗'], failedSegment: 'none' };
}
