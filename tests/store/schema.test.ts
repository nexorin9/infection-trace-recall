/**
 * 任务 40：SQLite 表结构与迁移验证。
 * 断言：迁移幂等、六类表字段齐全、按月分区与索引存在、迁移失败整体回滚、10 万行级月度导入容量。
 */

import { rmSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { openDatabase } from '../../src/store/db.js';
import {
  CORE_TABLES,
  CURRENT_SCHEMA_VERSION,
  MIGRATIONS,
  assertMonth,
  createStoreDb,
  ensureMonthlyPartition,
  migrate,
  type StoreDb,
} from '../../src/store/schema.js';

function tableNames(db: StoreDb): string[] {
  return (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{
      name: string;
    }>
  ).map((r) => String(r.name));
}

function columnNames(db: StoreDb, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((r) => String(r.name));
}

function indexNames(db: StoreDb, table: string): string[] {
  return (db.prepare(`PRAGMA index_list(${table})`).all() as Array<{ name: string }>).map((r) => String(r.name));
}

function indexColumns(db: StoreDb, index: string): string[] {
  return (db.prepare(`PRAGMA index_info(${index})`).all() as Array<{ name: string }>).map((r) => String(r.name));
}

describe('store/schema 迁移幂等与表结构', () => {
  it('迁移按序执行且重复执行幂等，版本记录不重复', () => {
    const db = createStoreDb(':memory:');
    expect(migrate(db)).toBe(CURRENT_SCHEMA_VERSION);
    expect(migrate(db)).toBe(CURRENT_SCHEMA_VERSION);
    expect(migrate(db)).toBe(CURRENT_SCHEMA_VERSION);

    const rows = db.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all() as Array<{
      version: number;
      name: string;
    }>;
    expect(rows).toEqual(MIGRATIONS.map((m) => ({ version: m.version, name: m.name })));

    for (const table of CORE_TABLES) {
      expect(tableNames(db)).toContain(table);
    }
    db.close();
  });

  it('六类核心表字段齐全，主键与关键索引存在', () => {
    const db = createStoreDb(':memory:');
    migrate(db);

    expect(columnNames(db, 'runs')).toEqual(['run_id', 'case_no', 'chain_version', 'state', 'created_at']);
    expect(columnNames(db, 'run_nodes')).toEqual([
      'run_id',
      'node',
      'acceptance',
      'application',
      'reason_code',
      'value',
    ]);
    expect(columnNames(db, 'idempotency_keys')).toEqual(['scope', 'key', 'state', 'expires_at', 'terminal', 'created_at']);
    expect(columnNames(db, 'run_events')).toEqual([
      'seq',
      'run_id',
      'at',
      'type',
      'node',
      'actor',
      'code',
      'detail',
      'retry_count',
    ]);
    expect(columnNames(db, 'model_calls')).toEqual([
      'trace_id',
      'model',
      'prompt_hash',
      'prompt_tokens',
      'completion_tokens',
      'total_tokens',
      'duration_ms',
      'degraded',
      'reason',
      'at',
    ]);
    expect(columnNames(db, 'cssd_ledger_template')).toEqual([
      'id',
      'month',
      'lot_no',
      'sterilizer_id',
      'sterilize_date',
      'issued_or_no',
      'issued_at',
      'source_file',
      'line_no',
      'raw_line',
    ]);
    expect(columnNames(db, 'cssd_partitions')).toEqual(['month', 'table_name', 'row_count', 'created_at']);

    expect(indexColumns(db, 'idx_runs_case')).toEqual(['case_no', 'chain_version']);
    expect(indexColumns(db, 'idx_run_events_run_seq')).toEqual(['run_id', 'seq']);
    db.close();
  });

  it('迁移失败不留半套表（单事务回滚）', () => {
    const db = createStoreDb(':memory:');
    const badMigration = {
      version: 9,
      name: 'broken-migration',
      statements: [
        'CREATE TABLE should_not_survive (id INTEGER PRIMARY KEY)',
        'CREATE INDEX idx_missing_table ON nonexistent_table(id)',
      ],
    };
    expect(() => migrate(db, [badMigration])).toThrow();
    expect(tableNames(db)).not.toContain('should_not_survive');
    expect((db.prepare('SELECT version FROM schema_migrations').all() as unknown[]).length).toBe(0);
    // 回滚后仍可正常执行正式迁移
    expect(migrate(db)).toBe(CURRENT_SCHEMA_VERSION);
    db.close();
  });

  it('openDatabase 支持 CF_DB_PATH 文件落盘并跨连接存活', () => {
    const path = `C:/Users/Kami/Desktop/Agent-CFRS4/projects/round_166_20261215_175518/infection-trace-recall/.data/test-schema-${process.pid}.db`;
    const first = openDatabase(path);
    first
      .prepare('INSERT INTO runs (run_id, case_no, chain_version, state, created_at) VALUES (?, ?, ?, ?, ?)')
      .run('RUN-1', 'CASE-1', 'v1', 'received', '2024-03-01T00:00:00.000Z');
    first.close();

    const second = openDatabase(path);
    const rows = second.prepare('SELECT run_id, state FROM runs').all() as Array<{ run_id: string; state: string }>;
    expect(rows).toEqual([{ run_id: 'RUN-1', state: 'received' }]);
    second.close();
    // 清理测试用数据库文件
    rmSync(path, { force: true });
  });
});

describe('store/schema 批次台账按月分区', () => {
  it('分区键校验只接受 YYYYMM', () => {
    expect(assertMonth('202403')).toBe('202403');
    for (const bad of ['2024-03', '202413', '20240', 'abcdef', '20240301']) {
      expect(() => assertMonth(bad)).toThrow(/INVALID_PARTITION_MONTH/u);
    }
  });

  it('按月分区幂等，三元键与领用台次索引存在', () => {
    const db = createStoreDb(':memory:');
    migrate(db);

    expect(ensureMonthlyPartition(db, '202403')).toBe('cssd_ledger_202403');
    expect(ensureMonthlyPartition(db, '202403')).toBe('cssd_ledger_202403');
    expect(ensureMonthlyPartition(db, '202404')).toBe('cssd_ledger_202404');

    expect(tableNames(db)).toContain('cssd_ledger_202403');
    expect(tableNames(db)).toContain('cssd_ledger_202404');
    expect(indexNames(db, 'cssd_ledger_202403').sort()).toEqual(['idx_cssd_202403_or', 'idx_cssd_202403_triple']);
    expect(indexColumns(db, 'idx_cssd_202403_triple')).toEqual(['lot_no', 'sterilizer_id', 'sterilize_date']);
    expect(indexColumns(db, 'idx_cssd_202403_or')).toEqual(['issued_or_no']);

    const partitions = db.prepare('SELECT month, table_name FROM cssd_partitions ORDER BY month').all() as Array<{
      month: string;
      table_name: string;
    }>;
    expect(partitions).toEqual([
      { month: '202403', table_name: 'cssd_ledger_202403' },
      { month: '202404', table_name: 'cssd_ledger_202404' },
    ]);
    db.close();
  });

  it('按月分区支撑 10 万行级月度增量导入与三元键检索', () => {
    const db = createStoreDb(':memory:');
    migrate(db);
    const table = ensureMonthlyPartition(db, '202403');

    const insert = db.prepare(
      `INSERT INTO ${table} (month, lot_no, sterilizer_id, sterilize_date, issued_or_no, source_file, line_no, raw_line)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    db.exec('BEGIN');
    for (let i = 0; i < 100_000; i += 1) {
      insert.run('202403', `LOT-${String(i).padStart(6, '0')}`, 'SSD-A01', '2024-03-01', `OR-1-20240301-${String(i % 1000).padStart(4, '0')}`, 'cssd.csv', i + 2, 'RAW');
    }
    db.exec('COMMIT');

    const count = (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
    expect(count).toBe(100_000);

    const hit = db
      .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE lot_no = ? AND sterilizer_id = ? AND sterilize_date = ?`)
      .get('LOT-099999', 'SSD-A01', '2024-03-01') as { n: number };
    expect(hit.n).toBe(1);

    db.prepare('UPDATE cssd_partitions SET row_count = ? WHERE month = ?').run(count, '202403');
    const registered = (db.prepare('SELECT row_count FROM cssd_partitions WHERE month = ?').get('202403') as { row_count: number }).row_count;
    expect(registered).toBe(100_000);
    db.close();
  }, 30_000);
});
