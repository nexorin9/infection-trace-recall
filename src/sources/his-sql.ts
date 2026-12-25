/**
 * 取数形态①：HIS 只读视图适配器（正式只读 SQL 边界 + 可替换视图列映射表）。
 *
 * 凭据位：`CF_HIS_DSN`（只读账号连接串）。任何写语句在执行前被拒绝。
 * 院内 HIS 可能是 Oracle / SQL Server / 达梦等，本模块把「执行只读查询」抽成 `SqlQueryPort`：
 * 生产通过注入对应驱动实现，测试用本地 SQLite 只读库替身验证 SQL 与四类失败路径。
 * 替身不是最终对接方式，真实院内 DSN 尚未实连（见 progress.txt）。
 *
 * 失败路径（全部返回带错误码的失败行，不静默吞）：
 * - 连不上 / 拒绝 → SOURCE_UNAVAILABLE
 * - 视图列改名（映射缺失）→ FIELD_RENAMED
 * - 编码非 UTF-8 → ENCODING_ERROR
 * - 只读账号无 SELECT 权限 → PERMISSION_DENIED
 */

import { createRequire } from 'node:module';

/** Vitest 2.x 对 `node:sqlite` 的静态 ESM 解析有兼容问题，走 Node 原生 require 加载内置模块。 */
type DatabaseSyncType = {
  prepare(sql: string): { all(): unknown[]; run(...args: unknown[]): unknown };
  exec(sql: string): unknown;
  close(): void;
};
const nodeSqlite = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (path: string, options?: { readOnly?: boolean }) => DatabaseSyncType;
};
const DatabaseSync = nodeSqlite.DatabaseSync;

import { makeHisAnchor } from '../keys/evidence.js';
import {
  emptyBundle,
  type CaseTraceBundle,
  type SourceFetchOptions,
  type SourceFetchResult,
  type SourcePort,
} from './contract.js';
import { SourceError, makeFailedRow, type FailedRow } from './errors.js';

export const HIS_VIEW_NAME = 'V_HIS_OPERATION_AND_INFECTION';
export const HIS_DSN_ENV = 'CF_HIS_DSN';

/** 只读 SQL 白名单：只允许单条 SELECT / WITH 查询，拒绝一切写与多语句。 */
const FORBIDDEN_SQL = /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE|GRANT|REVOKE|EXEC|EXECUTE|ATTACH|PRAGMA|REPLACE|MERGE)\b/iu;

export function assertReadOnlySql(sql: string): void {
  const trimmed = sql.trim().replace(/;\s*$/u, '');
  if (!/^(SELECT|WITH)\b/iu.test(trimmed)) {
    throw new SourceError('PERMISSION_DENIED', '只读账号仅允许 SELECT 查询');
  }
  if (trimmed.includes(';') || FORBIDDEN_SQL.test(trimmed)) {
    throw new SourceError('PERMISSION_DENIED', '语句含写操作或多语句，执行前已拒绝');
  }
}

/** 查询端口：真实院内由对应数据库驱动实现，本地替身用 SQLite 只读库。 */
export interface SqlQueryPort {
  query(sql: string): Promise<Record<string, unknown>[]>;
  close?(): void;
}

/** 默认视图列映射表：院内换厂商时只替换本表，不动业务代码。 */
export const DEFAULT_HIS_COLUMN_MAP: Record<string, string[]> = {
  case_no: ['case_no', 'CASE_NO', '病例号'],
  case_date: ['case_date', 'CASE_DATE', '感染日期'],
  dept: ['dept', 'DEPT', '科室'],
  surgery_name: ['surgery_name', 'SURGERY_NAME', '手术名称'],
  surgery_code: ['surgery_code', 'SURGERY_CODE', '手术编码'],
  incision_type: ['incision_type', 'INCISION_TYPE', '切口类型'],
  or_no: ['or_no', 'OR_NO', '手术台次号'],
  or_start: ['or_start', 'OR_START', '手术开始时间'],
  or_end: ['or_end', 'OR_END', '手术结束时间'],
  specimen_no: ['specimen_no', 'SPECIMEN_NO', '标本号'],
  pathogen: ['pathogen', 'PATHOGEN', '病原体'],
  send_date: ['send_date', 'SEND_DATE', '送检日期'],
  report_date: ['report_date', 'REPORT_DATE', '报告日期'],
  site_desc: ['site_desc', 'SITE_DESC', '感染部位描述'],
  lot_no: ['lot_no', 'LOT_NO', '灭菌批号'],
  sterilizer_id: ['sterilizer_id', 'STERILIZER_ID', '灭菌器编号'],
  sterilize_date: ['sterilize_date', 'STERILIZE_DATE', '灭菌日期'],
  issued_or_no: ['issued_or_no', 'ISSUED_OR_NO', '领用台次'],
  issued_at: ['issued_at', 'ISSUED_AT', '领用时间'],
};

export const HIS_REQUIRED_COLUMNS = [
  'case_no',
  'case_date',
  'dept',
  'surgery_code',
  'incision_type',
  'or_no',
  'or_start',
] as const;

export type HisSqlAdapterOptions = {
  dsn?: string;
  viewName?: string;
  columnMap?: Record<string, string[]>;
  queryPort?: SqlQueryPort;
};

/** 由 DSN 构造只读 SQLite 查询端口；仅支持 `sqlite:` 前缀，其他 DSN 需注入驱动。 */
export function sqliteReadOnlyQueryPort(dsn: string): SqlQueryPort {
  const filePath = dsn.replace(/^sqlite:/u, '');
  return {
    async query(sql: string): Promise<Record<string, unknown>[]> {
      assertReadOnlySql(sql);
      const db = new DatabaseSync(filePath, { readOnly: true });
      try {
        return db.prepare(sql).all() as Record<string, unknown>[];
      } finally {
        db.close();
      }
    },
  };
}

function classifyDbError(err: unknown): SourceError {
  const message = (err as Error).message ?? '';
  if (/SELECT\s+(denied|permission)|permission\s+denied|SQLITE_READONLY|access\s+denied|not\s+authorized/iu.test(message)) {
    return new SourceError('PERMISSION_DENIED', message);
  }
  if (/ECONNREFUSED|ENOTFOUND|SQLITE_CANTOPEN|unable to open|connection\s+(refused|failed)/iu.test(message)) {
    return new SourceError('SOURCE_UNAVAILABLE', message);
  }
  return new SourceError('SOURCE_UNAVAILABLE', message);
}

function decodeUtf8Strict(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  let text = String(value);
  if (Buffer.isBuffer(value)) {
    text = new TextDecoder('utf-8', { fatal: true }).decode(value);
  }
  if (text.includes('\uFFFD') || /[\uDC80-\uDCFF]/u.test(text)) {
    throw new SourceError('ENCODING_ERROR', 'HIS 视图字段非 UTF-8 或含替换字符');
  }
  return text;
}

export class HisSqlAdapter implements SourcePort {
  readonly id = 'his-sql' as const;
  private readonly dsn: string;
  private readonly viewName: string;
  private readonly columnMap: Record<string, string[]>;
  private readonly queryPort?: SqlQueryPort;

  constructor(options: HisSqlAdapterOptions = {}) {
    this.dsn = options.dsn ?? process.env[HIS_DSN_ENV] ?? '';
    this.viewName = options.viewName ?? HIS_VIEW_NAME;
    // 列别名覆盖表按字段增量合并：补一列新别名不应把其余默认别名抹掉。
    this.columnMap = Object.fromEntries(
      Object.entries(DEFAULT_HIS_COLUMN_MAP).map(([canonical, aliases]) => [
        canonical,
        options.columnMap?.[canonical]
          ? [...options.columnMap[canonical], ...aliases]
          : [...aliases],
      ])
    );
    this.queryPort = options.queryPort;
  }

  private get port(): SqlQueryPort {
    if (this.queryPort) {
      return this.queryPort;
    }
    if (this.dsn.length === 0) {
      throw new SourceError('SOURCE_UNAVAILABLE', `未配置 ${HIS_DSN_ENV}`);
    }
    if (!this.dsn.startsWith('sqlite:')) {
      throw new SourceError(
        'SOURCE_UNAVAILABLE',
        `DSN 协议需注入对应院内驱动实现（当前仅内置 sqlite: 只读替身）`
      );
    }
    return sqliteReadOnlyQueryPort(this.dsn);
  }

  /** 生成只读 SQL（含可选的病例号过滤）；写语句在进入前被拦截。 */
  buildSql(caseNo?: string): string {
    const sql = `SELECT * FROM ${this.viewName}${caseNo ? ` WHERE case_no = '${caseNo.replace(/'/gu, "''")}'` : ''}`;
    assertReadOnlySql(sql);
    return sql;
  }

  /** 把视图列名映射到内部字段名；列名改了但映射表未覆盖时返回 FIELD_RENAMED。 */
  resolveColumns(rowKeys: string[], override?: Record<string, string>): Record<string, string> {
    const resolved: Record<string, string> = {};
    const available = new Set(rowKeys);
    for (const [canonical, aliases] of Object.entries(this.columnMap)) {
      const forced = override?.[canonical];
      const candidates = forced ? [forced, ...aliases] : aliases;
      const hit = candidates.find((alias) => available.has(alias));
      if (hit) {
        resolved[canonical] = hit;
      }
    }
    const missing = HIS_REQUIRED_COLUMNS.filter((column) => !resolved[column]);
    if (missing.length > 0) {
      throw new SourceError(
        'FIELD_RENAMED',
        `视图 ${this.viewName} 缺少列：${missing.join('、')}（可在列映射表补齐）`
      );
    }
    return resolved;
  }

  async fetch(options: SourceFetchOptions = {}): Promise<SourceFetchResult> {
    const failedRows: FailedRow[] = [];
    const bundles: CaseTraceBundle[] = [];
    try {
      const sql = this.buildSql(options.caseNo);
      const rows = await this.port.query(sql);
      if (rows.length === 0) {
        failedRows.push(makeFailedRow('NOT_FOUND', options.caseNo ?? 'ALL', this.viewName, '视图无匹配记录'));
        return { source: this.id, bundles, failedRows };
      }
      const columns = this.resolveColumns(Object.keys(rows[0] as object), options.columnMap);
      for (const [index, row] of rows.entries()) {
        const rowId = String(row[columns.case_no ?? 'case_no'] ?? `row-${index + 1}`);
        try {
          const bundle = emptyBundle();
          for (const [canonical, viewColumn] of Object.entries(columns)) {
            (bundle as unknown as Record<string, string>)[canonical] = decodeUtf8Strict(
              row[viewColumn]
            );
          }
          bundle.evidence = [
            makeHisAnchor(this.viewName, bundle.or_no, 'or_start', bundle.or_start),
            makeHisAnchor(this.viewName, bundle.case_no, 'case_date', bundle.case_date),
          ];
          bundles.push(bundle);
        } catch (err) {
          const sourceErr =
            err instanceof SourceError ? err : new SourceError('ENCODING_ERROR', (err as Error).message);
          failedRows.push(sourceErr.toFailedRow(rowId, this.viewName));
        }
      }
      return { source: this.id, bundles, failedRows };
    } catch (err) {
      const sourceErr = err instanceof SourceError ? err : classifyDbError(err);
      failedRows.push(sourceErr.toFailedRow(options.caseNo ?? 'ALL', this.viewName));
      return { source: this.id, bundles, failedRows };
    }
  }
}
