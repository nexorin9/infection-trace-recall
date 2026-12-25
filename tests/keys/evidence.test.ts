/**
 * 任务 8：三类行级证据锚点回放测试（回放结果与原文逐字相等）。
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  extractByJsonPath,
  makeFileAnchor,
  makeHisAnchor,
  makeLisAnchor,
  replayTypedAnchor,
} from '../../src/keys/evidence.js';

describe('三类证据锚点回放', () => {
  it('CSSD 文件锚点：按文件路径 + 行号回放，与原文行逐字相等', () => {
    const dir = mkdtempSync(join(tmpdir(), 'itr-evidence-'));
    try {
      const file = join(dir, '台账.csv');
      const raw = 'B20240301-001,SSD-A01,2024-03-01,<OR-1>,郜某某';
      writeFileSync(file, `批号,灭菌器,灭菌日期,台次,灭菌员\n${raw}\n`, 'utf-8');
      const anchor = makeFileAnchor(file, 2, raw);
      const replay = replayTypedAnchor(anchor);
      expect(replay.ok).toBe(true);
      expect(replay.rawLine).toBe(raw);
      expect(replayTypedAnchor(makeFileAnchor(file, 2, '被改过的行')).ok).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('HIS 视图锚点：按视图名 + 主键取记录字段，逐字相等', () => {
    const hisRows: Record<string, string> = {
      '<OR-1>': '<OR-1>|2024-03-05T08:30:00|ORTHO-KNEE|I',
    };
    const raw = '2024-03-05T08:30:00';
    const anchor = makeHisAnchor('V_HIS_OPERATION', '<OR-1>', 'or_start', raw);
    const lookup = (source: string, key: string) => {
      if (source !== 'V_HIS_OPERATION') {
        return undefined;
      }
      const row = hisRows[key];
      if (!row) {
        return undefined;
      }
      const fields = row.split('|');
      return { or_no: fields[0], or_start: fields[1], surgery_code: fields[2], incision_type: fields[3] };
    };
    expect(replayTypedAnchor(anchor, lookup)).toEqual({ ok: true, rawLine: raw });
    expect(replayTypedAnchor(makeHisAnchor('V_HIS_OPERATION', '<OR-404>', 'or_start', raw), lookup).ok).toBe(false);
  });

  it('LIS 接口锚点：按标本号 + 响应 JSON 路径取原始值，逐字相等', () => {
    const response = {
      code: 0,
      data: { specimen_no: '<SPEC-1>', pathogen: '金黄色葡萄球菌', send_date: '2024-03-07' },
    };
    const anchor = makeLisAnchor(
      '/api/v1/microbiology/{specimen_no}',
      '<SPEC-1>',
      '$.data.pathogen',
      '金黄色葡萄球菌'
    );
    const lookup = (source: string, key: string) =>
      source === '/api/v1/microbiology/{specimen_no}' && key === '<SPEC-1>' ? response : undefined;
    expect(replayTypedAnchor(anchor, lookup)).toEqual({ ok: true, rawLine: '金黄色葡萄球菌' });
    expect(extractByJsonPath(response, '$.data.send_date')).toBe('2024-03-07');
    expect(replayTypedAnchor(makeLisAnchor('/api/v1/microbiology/{specimen_no}', '<SPEC-1>', '$.data.missing', 'x'), lookup).ok).toBe(
      false
    );
  });

  it('缺少记录取回端口时显式报 ANCHOR_LOOKUP_MISSING，不静默失败', () => {
    const anchor = makeHisAnchor('V_HIS_OPERATION', '<OR-1>', 'or_start', 'x');
    expect(replayTypedAnchor(anchor).error).toContain('ANCHOR_LOOKUP_MISSING');
  });
});
