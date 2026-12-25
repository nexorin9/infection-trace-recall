/**
 * 任务 18：R1 编码匹配判定算子（三段条件各自否定 + 全部满足）。
 */

import { describe, expect, it } from 'vitest';

import { encodingMatch, linkEncoding, type R1Input } from '../../src/trace/link-encoding.js';

const base: R1Input = {
  caseNo: '<CASE-R1>',
  infectionSiteCode: 'ORTHO-KNEE',
  surgeryCode: 'ORTHO-KNEE',
  incisionType: 'I',
  orStart: '2024-03-05T08:30:00',
  orEnd: '2024-03-05T10:15:00',
  caseDate: '2024-03-07',
  sendDate: '2024-03-07',
};

describe('R1 感染病例 → 手术台次', () => {
  it('三段条件全部满足 → linked', () => {
    const result = linkEncoding(base);
    expect(result.verdict).toBe('linked');
    expect(result.failedSegment).toBe('none');
  });

  it('编码段不满足 → unlinked 并说明是哪一段', () => {
    const result = linkEncoding({ ...base, infectionSiteCode: 'PNEUMONIA' });
    expect(result.verdict).toBe('unlinked');
    expect(result.failedSegment).toBe('encoding');
    expect(result.reasons[0]).toContain('SITE_CODE_MISMATCH');
  });

  it('手术时间窗不覆盖 case_date → unlinked，failedSegment=window', () => {
    const result = linkEncoding({ ...base, caseDate: '2024-05-01' });
    expect(result.verdict).toBe('unlinked');
    expect(result.failedSegment).toBe('window');
    expect(result.reasons.join(' ')).toContain('CASE_DATE_OUT_OF_WINDOW');
  });

  it('send_date 不在观察窗 → unlinked', () => {
    const result = linkEncoding({ ...base, sendDate: '2024-01-01' });
    expect(result.verdict).toBe('unlinked');
    expect(result.reasons.join(' ')).toContain('SEND_DATE_OUT_OF_WINDOW');
  });

  it('相近但不等价编码 → reject 候选，不做模糊包含', () => {
    expect(encodingMatch('ORTHO-HIP', 'ORTHO-KNEE', 'I')).toEqual({ exact: false, nearMiss: true });
    const result = linkEncoding({ ...base, infectionSiteCode: 'ORTHO-HIP' });
    expect(result.verdict).toBe('reject');
    expect(result.failedSegment).toBe('encoding');
    expect(result.reasons[0]).toContain('SITE_CODE_NEAR_MISS');
  });

  it('切口编码精确匹配路径', () => {
    expect(encodingMatch('INCISION-I', 'ORTHO-KNEE', 'I').exact).toBe(true);
    expect(linkEncoding({ ...base, infectionSiteCode: 'INCISION-I' }).verdict).toBe('linked');
  });
});
