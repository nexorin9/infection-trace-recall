/**
 * 幂等键存取与去重（同键只落一条）。
 *
 * 键 = 业务键 + 作用域（上报 / 回调 / 指令），对应 idempotency_keys 表主键 (scope, key)。
 * 原子占用：BEGIN IMMEDIATE 占键 + 业务写入在同一事务内完成，任一失败整体回滚；
 * 并发下同键只有一个占用者成功（SQLite 写锁串行化 + 主键唯一约束）。
 * TTL 清理：超过保留期的可清，但已终态上报记录的键永久保留（终态证据要留住）。
 */

import { openDatabase } from './db.js';
import type { StoreDb } from './schema.js';

export const IDEMPOTENCY_SCOPES = ['report', 'callback', 'command'] as const;
export type IdempotencyScope = (typeof IDEMPOTENCY_SCOPES)[number];

export const DEFAULT_TTL_MS: Record<IdempotencyScope, number> = {
  report: 30 * 24 * 60 * 60 * 1000,
  callback: 24 * 60 * 60 * 1000,
  command: 24 * 60 * 60 * 1000,
};

export type IdempotencyRecord = {
  scope: IdempotencyScope;
  key: string;
  state: string;
  expiresAt: string;
  terminal: boolean;
  createdAt: string;
};

export type ClaimResult<T> =
  | { acquired: true; duplicate: false; value: T; record: IdempotencyRecord }
  | { acquired: false; duplicate: true; value?: undefined; record: IdempotencyRecord };

export type ClaimOptions = {
  ttlMs?: number;
  nowMs?: number;
  /** 占键时写入的状态摘要（非 PHI）。 */
  state?: string;
  /** 是否为终态上报记录（终态键不参与 TTL 清理）。 */
  terminal?: boolean;
};

function assertScope(scope: string): IdempotencyScope {
  if (!(IDEMPOTENCY_SCOPES as readonly string[]).includes(scope)) {
    throw new Error(`UNKNOWN_IDEMPOTENCY_SCOPE: ${scope}`);
  }
  return scope as IdempotencyScope;
}

function assertKey(key: string): string {
  if (!key || key.trim().length === 0) {
    throw new Error('EMPTY_IDEMPOTENCY_KEY');
  }
  return key;
}

function rowToRecord(row: Record<string, unknown>): IdempotencyRecord {
  return {
    scope: assertScope(String(row.scope)),
    key: String(row.key),
    state: String(row.state),
    expiresAt: String(row.expires_at),
    terminal: Number(row.terminal) === 1,
    createdAt: String(row.created_at),
  };
}

export function makeIdempotencyKey(scope: IdempotencyScope, businessKey: string): string {
  return `${assertScope(scope)}:${assertKey(businessKey)}`;
}

export class IdempotencyStore {
  private readonly db: StoreDb;
  private readonly ownsDb: boolean;

  constructor(db: StoreDb | string = openDatabase()) {
    if (typeof db === 'string') {
      this.db = openDatabase(db);
      this.ownsDb = true;
    } else {
      this.db = db;
      this.ownsDb = false;
    }
  }

  get(scope: IdempotencyScope, key: string): IdempotencyRecord | undefined {
    const row = this.db.prepare('SELECT * FROM idempotency_keys WHERE scope = ? AND key = ?').get(assertScope(scope), assertKey(key)) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToRecord(row) : undefined;
  }

  /** 原子占键 + 执行业务写入；同键重复触发直接返回既有记录，不重复执行 write。 */
  claim<T>(scope: IdempotencyScope, key: string, write: () => T, options: ClaimOptions = {}): ClaimResult<T> {
    const s = assertScope(scope);
    const k = assertKey(key);
    const nowMs = options.nowMs ?? Date.now();
    const at = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + (options.ttlMs ?? DEFAULT_TTL_MS[s])).toISOString();
    const terminal = options.terminal === true ? 1 : 0;
    const state = options.state ?? 'processing';

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.db.prepare('SELECT * FROM idempotency_keys WHERE scope = ? AND key = ?').get(s, k) as
        | Record<string, unknown>
        | undefined;
      if (existing) {
        this.db.exec('COMMIT');
        return { acquired: false, duplicate: true, record: rowToRecord(existing) };
      }
      this.db
        .prepare(
          'INSERT INTO idempotency_keys (scope, key, state, expires_at, terminal, created_at) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run(s, k, state, expiresAt, terminal, at);
      const value = write();
      this.db.exec('COMMIT');
      return { acquired: true, duplicate: false, value, record: this.get(s, k)! };
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /** 标记终态：终态键即使超过 TTL 也不清理。 */
  markTerminal(scope: IdempotencyScope, key: string, state = 'reported'): void {
    this.db
      .prepare('UPDATE idempotency_keys SET terminal = 1, state = ? WHERE scope = ? AND key = ?')
      .run(state, assertScope(scope), assertKey(key));
  }

  /** 只清理过期且非终态的键；返回删除条数。 */
  purgeExpired(nowMs = Date.now()): number {
    const now = new Date(nowMs).toISOString();
    const result = this.db
      .prepare('DELETE FROM idempotency_keys WHERE terminal = 0 AND expires_at <> \'\' AND expires_at <= ?')
      .run(now);
    return Number(result.changes);
  }

  /** 列出全部键（供运维核对，不返回业务 PHI）。 */
  list(scope?: IdempotencyScope): IdempotencyRecord[] {
    const rows = scope
      ? (this.db.prepare('SELECT * FROM idempotency_keys WHERE scope = ? ORDER BY scope, key').all(assertScope(scope)) as Record<string, unknown>[])
      : (this.db.prepare('SELECT * FROM idempotency_keys ORDER BY scope, key').all() as Record<string, unknown>[]);
    return rows.map(rowToRecord);
  }

  close(): void {
    if (this.ownsDb) this.db.close();
  }
}
