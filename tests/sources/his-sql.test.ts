/**
 * 任务 10：HIS 只读视图适配器测试。
 *
 * 文件头声明：本地替身（SQLite 只读库 + 注入查询端口），非最终对接方式；
 * 生产凭据位 CF_HIS_DSN 与视图列映射表已在产品代码中落盘，真实院内 DSN 尚未实连。
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (path: string) => {
    exec(sql: string): unknown;
    prepare(sql: string): { run(...args: unknown[]): unknown };
    close(): void;
  };
};

import {
  assertReadOnlySql,
  HisSqlAdapter,
  sqliteReadOnlyQueryPort,
} from '../../src/sources/his-sql.js';
import { SourceError } from '../../src/sources/errors.js';

function makeHisFixture(columns: string[], rows: string[][]): { dir: string; dsn: string } {
  const dir = mkdtempSync(join(tmpdir(), 'itr-his-'));
  const file = join(dir, 'his.sqlite');
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE V_HIS_OPERATION_AND_INFECTION (${columns.join(' TEXT, ')} TEXT)`);
  const insert = db.prepare(
    `INSERT INTO V_HIS_OPERATION_AND_INFECTION (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`
  );
  for (const row of rows) {
    insert.run(...row);
  }
  db.close();
  return { dir, dsn: `sqlite:${file}` };
}

const COLUMNS = [
  'case_no', 'case_date', 'dept', 'surgery_name', 'surgery_code', 'incision_type',
  'or_no', 'or_start', 'or_end', 'specimen_no', 'pathogen', 'send_date', 'report_date', 'site_desc',
];

describe('HIS 只读视图适配器（本地替身，非最终对接方式）', () => {
  it('正常路径：读只读视图 → CaseTraceBundle 带 HIS 锚点', async () => {
    const fixture = makeHisFixture(COLUMNS, [
      ['<CASE-1>', '2024-03-07', '骨科', '膝关节置换', 'ORTHO-KNEE', 'I', '<OR-1>', '2024-03-05T08:30:00', '2024-03-05T10:15:00', '<SPEC-1>', '金黄色葡萄球菌', '2024-03-07', '2024-03-08', '膝关节切口红肿'],
    ]);
    try {
      const adapter = new HisSqlAdapter({ dsn: fixture.dsn });
      const result = await adapter.fetch({ caseNo: '<CASE-1>' });
      expect(result.source).toBe('his-sql');
      expect(result.failedRows).toEqual([]);
      expect(result.bundles.length).toBe(1);
      expect(result.bundles[0]?.case_no).toBe('<CASE-1>');
      expect(result.bundles[0]?.pathogen).toBe('金黄色葡萄球菌');
      expect(result.bundles[0]?.evidence[0]?.sourceFile).toBe('V_HIS_OPERATION_AND_INFECTION');
    } finally {
      rmSync(fixture.dir, { recursive: true, force: true });
    }
  });

  it('失败路径① 连不上 → SOURCE_UNAVAILABLE 失败行', async () => {
    const adapter = new HisSqlAdapter({ dsn: 'sqlite:C:/nonexistent/his.sqlite' });
    const result = await adapter.fetch();
    expect(result.bundles).toEqual([]);
    expect(result.failedRows[0]?.code).toBe('SOURCE_UNAVAILABLE');
  });

  it('失败路径② 视图列改名（映射缺失）→ FIELD_RENAMED 失败行', async () => {
    const renamed = COLUMNS.map((c) => (c === 'surgery_code' ? 'op_code_v2' : c));
    const fixture = makeHisFixture(renamed, [Array(COLUMNS.length).fill('<X>')]);
    try {
      const adapter = new HisSqlAdapter({ dsn: fixture.dsn });
      const result = await adapter.fetch();
      expect(result.failedRows[0]?.code).toBe('FIELD_RENAMED');
      expect(result.failedRows[0]?.details).toContain('surgery_code');
      // 只改列映射表即可恢复，不动代码
      const fixed = new HisSqlAdapter({
        dsn: fixture.dsn,
        columnMap: { surgery_code: ['op_code_v2'] },
      });
      // 其余列仍缺映射；用注入映射补齐后应能解析
      expect(fixed.resolveColumns(renamed).surgery_code).toBe('op_code_v2');
    } finally {
      rmSync(fixture.dir, { recursive: true, force: true });
    }
  });

  it('失败路径③ 编码非 UTF-8 → ENCODING_ERROR 失败行', async () => {
    const fixture = makeHisFixture(COLUMNS, [Array(COLUMNS.length).fill('<X>')]);
    try {
      const adapter = new HisSqlAdapter({
        dsn: fixture.dsn,
        queryPort: {
          async query() {
            return [Object.fromEntries(COLUMNS.map((c) => [c, c === 'surgery_name' ? '\uFFFD坏编码' : '<X>']))];
          },
        },
      });
      const result = await adapter.fetch();
      expect(result.failedRows[0]?.code).toBe('ENCODING_ERROR');
    } finally {
      rmSync(fixture.dir, { recursive: true, force: true });
    }
  });

  it('失败路径④ 只读账号无 SELECT 权限 → PERMISSION_DENIED 失败行', async () => {
    const adapter = new HisSqlAdapter({
      dsn: 'sqlite:unused',
      queryPort: {
        async query() {
          throw new Error('SELECT permission denied for read-only account');
        },
      },
    });
    const result = await adapter.fetch();
    expect(result.failedRows[0]?.code).toBe('PERMISSION_DENIED');
  });

  it('只读保护：任何写语句在执行前被拒绝', async () => {
    for (const sql of [
      'DELETE FROM V_HIS_OPERATION_AND_INFECTION',
      'SELECT 1; DROP TABLE V_HIS_OPERATION_AND_INFECTION',
      'UPDATE V_HIS_OPERATION_AND_INFECTION SET case_no = ?',
    ]) {
      expect(() => assertReadOnlySql(sql)).toThrow(SourceError);
      try {
        assertReadOnlySql(sql);
      } catch (err) {
        expect((err as SourceError).code).toBe('PERMISSION_DENIED');
      }
    }
  });
});
