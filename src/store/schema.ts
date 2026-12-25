/**
 * SQLite 表结构与按版本迁移（状态落本机 SQLite，跨进程存活）。
 *
 * 迁移机制：带版本号的迁移脚本按序执行，每条迁移在单个事务内完成；
 * 重复执行幂等（已应用版本跳过）；任一迁移失败整体回滚，不留半套表。
 * 批次台账按月分区（分区键 = 灭菌月份 YYYYMM），为 10 万行级月度增量导入留容量口径。
 */

import { createRequire } from 'node:module';

type DatabaseSyncType = {
  prepare(sql: string): {
    all(...args: unknown[]): unknown[];
    get(...args: unknown[]): unknown;
    run(...args: unknown[]): { changes: number; lastInsertRowid: number | bigint };
  };
  exec(sql: string): unknown;
  close(): void;
};

const nodeSqlite = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (path: string) => DatabaseSyncType;
};

export type StoreDb = DatabaseSyncType;
export const createStoreDb = (path: string): StoreDb => new nodeSqlite.DatabaseSync(path);

export const CURRENT_SCHEMA_VERSION = 3;

export const CORE_TABLES = [
  'runs',
  'run_nodes',
  'idempotency_keys',
  'run_events',
  'model_calls',
  'cssd_ledger_template',
  'cssd_partitions',
] as const;

export type Migration = {
  version: number;
  name: string;
  statements: readonly string[];
};

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'create-migration-meta',
    statements: [
      `CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      )`,
    ],
  },
  {
    version: 2,
    name: 'create-core-tables-and-ledger-template',
    statements: [
      `CREATE TABLE IF NOT EXISTS runs (
        run_id TEXT PRIMARY KEY,
        case_no TEXT NOT NULL,
        chain_version TEXT NOT NULL,
        state TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_runs_case ON runs(case_no, chain_version)`,
      `CREATE TABLE IF NOT EXISTS run_nodes (
        run_id TEXT NOT NULL,
        node TEXT NOT NULL,
        acceptance TEXT NOT NULL,
        application TEXT NOT NULL,
        reason_code TEXT NOT NULL DEFAULT '',
        value TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (run_id, node)
      )`,
      `CREATE TABLE IF NOT EXISTS idempotency_keys (
        scope TEXT NOT NULL,
        key TEXT NOT NULL,
        state TEXT NOT NULL,
        expires_at TEXT NOT NULL DEFAULT '',
        terminal INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        PRIMARY KEY (scope, key)
      )`,
      `CREATE TABLE IF NOT EXISTS run_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL,
        at TEXT NOT NULL,
        type TEXT NOT NULL,
        node TEXT NOT NULL DEFAULT '',
        actor TEXT NOT NULL DEFAULT '',
        code TEXT NOT NULL DEFAULT '',
        detail TEXT NOT NULL DEFAULT '',
        retry_count INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE INDEX IF NOT EXISTS idx_run_events_run_seq ON run_events(run_id, seq)`,
      `CREATE TABLE IF NOT EXISTS model_calls (
        trace_id TEXT PRIMARY KEY,
        model TEXT NOT NULL,
        prompt_hash TEXT NOT NULL,
        prompt_tokens INTEGER NOT NULL DEFAULT 0,
        completion_tokens INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        degraded INTEGER NOT NULL DEFAULT 0,
        reason TEXT NOT NULL DEFAULT '',
        at TEXT NOT NULL
      )`,
      // 批次台账按月分区模板 + 分区登记表；分区键 = 灭菌月份 YYYYMM。
      `CREATE TABLE IF NOT EXISTS cssd_ledger_template (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        month TEXT NOT NULL,
        lot_no TEXT NOT NULL,
        sterilizer_id TEXT NOT NULL,
        sterilize_date TEXT NOT NULL,
        issued_or_no TEXT NOT NULL,
        issued_at TEXT NOT NULL DEFAULT '',
        source_file TEXT NOT NULL,
        line_no INTEGER NOT NULL,
        raw_line TEXT NOT NULL DEFAULT ''
      )`,
      `CREATE TABLE IF NOT EXISTS cssd_partitions (
        month TEXT PRIMARY KEY,
        table_name TEXT NOT NULL,
        row_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      )`,
    ],
  },
  {
    version: 3,
    name: 'create-cssd-import-fingerprints',
    statements: [
      `CREATE TABLE IF NOT EXISTS cssd_imports (
        file_name TEXT NOT NULL,
        size INTEGER NOT NULL,
        mtime_ms INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        status TEXT NOT NULL,
        row_count INTEGER NOT NULL DEFAULT 0,
        failed_rows_json TEXT NOT NULL DEFAULT '[]',
        imported_at TEXT NOT NULL,
        PRIMARY KEY (file_name, size, mtime_ms, sha256)
      )`,
    ],
  },
];

function appliedVersions(db: StoreDb): Set<number> {
  const rows = db.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: number }>;
  return new Set(rows.map((r) => Number(r.version)));
}

/** 按序执行未应用迁移；每条迁移在单事务内完成，失败整体回滚。 */
export function migrate(db: StoreDb, migrations: readonly Migration[] = MIGRATIONS): number {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
  const applied = appliedVersions(db);
  let last = 0;
  for (const migration of migrations) {
    if (applied.has(migration.version)) {
      last = Math.max(last, migration.version);
      continue;
    }
    db.exec('BEGIN');
    try {
      for (const statement of migration.statements) {
        db.exec(statement);
      }
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
        migration.version,
        migration.name,
        new Date().toISOString()
      );
      db.exec('COMMIT');
      last = Math.max(last, migration.version);
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  return last;
}

export function assertMonth(month: string): string {
  if (!/^\d{4}(0[1-9]|1[0-2])$/u.test(month)) {
    throw new Error(`INVALID_PARTITION_MONTH: ${month}`);
  }
  return month;
}

/** 按月创建分区表与索引（幂等）；分区键 = 灭菌月份 YYYYMM。 */
export function ensureMonthlyPartition(db: StoreDb, month: string): string {
  const ym = assertMonth(month);
  const table = `cssd_ledger_${ym}`;
  db.exec(`CREATE TABLE IF NOT EXISTS ${table} (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    month TEXT NOT NULL,
    lot_no TEXT NOT NULL,
    sterilizer_id TEXT NOT NULL,
    sterilize_date TEXT NOT NULL,
    issued_or_no TEXT NOT NULL,
    issued_at TEXT NOT NULL DEFAULT '',
    source_file TEXT NOT NULL,
    line_no INTEGER NOT NULL,
    raw_line TEXT NOT NULL DEFAULT ''
  )`);
  // 三元键索引 + 领用台次索引，支撑 10 万行级月度增量导入后的快速追溯。
  db.exec(`CREATE INDEX IF NOT EXISTS idx_cssd_${ym}_triple ON ${table}(lot_no, sterilizer_id, sterilize_date)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_cssd_${ym}_or ON ${table}(issued_or_no)`);
  db.prepare('INSERT OR IGNORE INTO cssd_partitions (month, table_name, row_count, created_at) VALUES (?, ?, 0, ?)').run(
    ym,
    table,
    new Date().toISOString()
  );
  return table;
}
