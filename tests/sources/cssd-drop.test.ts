/**
 * 任务 12：CSSD 批次台账文件投递解析器七类脏形态测试。
 *
 * 机制同构：源产品严格字节流解析拒绝非法序列；本解析器对缺列 / 表头识别不出 /
 * 合并单元格错位 / 编码错 / 批号前导零被吞 / 重复批次号 / 末行截断均显式报错或归一化，
 * 绝不静默丢弃。
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { encode } from 'iconv-lite';
import { afterEach, describe, expect, it } from 'vitest';

import {
  CssdDropAdapter,
  LedgerParseError,
  normalizeLedgerRow,
  parseCssdLedger,
  parseCssdLedgerStrict,
} from '../../src/sources/cssd-drop.js';

const HEADER = '批号,灭菌器编号,灭菌日期,灭菌员,器械包名称,手术台次,领用时间';
const SAMPLE_ROW = 'B20240301-001,SSD-A01,2024-03-01,郜某某,骨科包,<OR-1>,2024-03-05T08:00:00';

const dirs: string[] = [];
function writeCsv(content: string, encoding: BufferEncoding = 'utf-8'): string {
  const dir = mkdtempSync(join(tmpdir(), 'itr-cssd-'));
  dirs.push(dir);
  const file = join(dir, '台账.csv');
  writeFileSync(file, content, encoding);
  return file;
}

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop() as string, { recursive: true, force: true });
  }
});

describe('CSSD 台账七类脏形态', () => {
  it('① 缺列 → COLUMN_MISSING 问题行，不产生批次', () => {
    const file = writeCsv(`${HEADER.replace(',灭菌日期', '')}\n${SAMPLE_ROW}\n`);
    const parsed = parseCssdLedger(file);
    expect(parsed.issues.some((i) => i.code === 'COLUMN_MISSING')).toBe(true);
    expect(parsed.rows).toEqual([]);
    expect(() => parseCssdLedgerStrict(file)).toThrow(LedgerParseError);
  });

  it('② 多表头识别不出 → HEADER_NOT_FOUND 显式失败', () => {
    const file = writeCsv('消毒供应室台账\n导出日期：2024-03-01\n甲,乙,丙\n1,2,3\n');
    expect(() => parseCssdLedger(file)).toThrow('HEADER_NOT_FOUND');
  });

  it('③ 合并单元格错位：批号为空的续行继承批次级列，新批次缺灭菌器不继承', () => {
    const proper = writeCsv(
      [
        HEADER,
        SAMPLE_ROW,
        ',,,,骨科包,<OR-2>,2024-03-05T10:00:00',
        'B20240302-002,,2024-03-02,昝某某,骨科包,<OR-3>,2024-03-06T08:00:00',
      ].join('\n')
    );
    const parsed = parseCssdLedger(proper);
    expect(parsed.rows.length).toBe(3);
    expect(parsed.rows[1]?.fields.sterilizer_id).toBe('SSD-A01');
    expect(parsed.rows[1]?.fields.lot_no).toBe('B20240301-001');
    expect(parsed.rows[2]?.fields.sterilizer_id).toBeUndefined();
    expect(normalizeLedgerRow(parsed.rows[2] as NonNullable<typeof parsed.rows[2]>).errors.join(' ')).toContain(
      'KEY_INCOMPLETE: 缺少 sterilizer_id'
    );
  });

  it('④ GB18030 生僻字解码正确，无 U+FFFD', () => {
    const file = writeCsv('', 'utf-8');
    writeFileSync(file, encode(`${HEADER}\n${SAMPLE_ROW}\n`, 'gb18030'));
    const parsed = parseCssdLedger(file);
    expect(parsed.encoding).toBe('gb18030');
    expect(parsed.rows[0]?.fields.sterilizer_operator).toBe('郜某某');
    expect(parsed.rows[0]?.evidence.rawLine).not.toContain('\uFFFD');
  });

  it('⑤ 批号前导零被吞 → 归一化保留 pad3，不丢失批次身份', () => {
    const file = writeCsv(`${HEADER}\nB20240301-1,SSD-A01,2024-03-01,郜某某,骨科包,<OR-1>,2024-03-05T08:00:00\n`);
    const row = parseCssdLedger(file).rows[0]!;
    expect(normalizeLedgerRow(row).lotNo).toBe('B-20240301-001');
  });

  it('⑥ 日期文本化与灭菌器空白归一化', () => {
    const file = writeCsv(`${HEADER}\nB20240301-001, ssd-a01 ,2024年3月1日,郜某某,骨科包,<OR-1>,2024-03-05T08:00:00\n`);
    const row = parseCssdLedger(file).rows[0]!;
    const normalized = normalizeLedgerRow(row);
    expect(normalized.sterilizeDate).toBe('2024-03-01');
    expect(normalized.sterilizerId).toBe('SSD-A01');
  });

  it('⑦ 末行截断 → ROW_TRUNCATED 显式失败（严格模式抛错）', () => {
    const file = writeCsv(`${HEADER}\n${SAMPLE_ROW}\nB20240302-002,SSD-A01,"2024-03-02,昝某某`);
    const parsed = parseCssdLedger(file);
    expect(parsed.issues.some((i) => i.code === 'ROW_TRUNCATED')).toBe(true);
    expect(() => parseCssdLedgerStrict(file)).toThrow('ROW_TRUNCATED');
  });

  it('重复批次号不产生第二条批次（CssdDropAdapter 去重并落 DUPLICATE_KEY）', async () => {
    const file = writeCsv(`${HEADER}\n${SAMPLE_ROW}\n${SAMPLE_ROW}\n`);
    const adapter = new CssdDropAdapter();
    const result = await adapter.fetch({ override: join(file, '..') });
    expect(result.source).toBe('cssd-drop');
    expect(result.bundles.length).toBe(1);
    expect(result.bundles[0]?.lot_no).toBe('B-20240301-001');
    expect(result.failedRows.some((r) => r.code === 'DUPLICATE_KEY')).toBe(true);
  });
});
