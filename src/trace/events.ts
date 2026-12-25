/**
 * run 节点级事件链落库与 before 游标分页查询。
 *
 * 改写源产品 `packages/server/src/fhir/operations/agentfetchlogs.ts` 的
 * Agent/$fetch-logs（limit + before 游标）：本产品的审计对象不是 agent 运行日志，
 * 而是「谁在什么时候取了哪个节点、拿到哪级回执、断言是否通过、重投几次」。
 *
 * 分页语义：事件按单调递增 seq 落库；before 游标返回 seq < before 的更早事件，
 * 默认按 seq 倒序（最近优先）返回 limit 条，nextBefore 取本页最后一条的 seq。
 * 由于 seq 是数据库主键且写入只追加，翻页顺序稳定、不重不漏。
 */

import { createRequire } from 'node:module';

type DatabaseSyncType = {
  prepare(sql: string): {
    all(...args: unknown[]): unknown[];
    run(...args: unknown[]): { changes: number; lastInsertRowid: number | bigint };
  };
  exec(sql: string): unknown;
  close(): void;
};

const nodeSqlite = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (path: string) => DatabaseSyncType;
};
const DatabaseSync = nodeSqlite.DatabaseSync;

export const EVENT_TYPES = [
  'fetch_request',
  'acceptance_ack',
  'application_ack',
  'assertion_result',
  'retry_count',
  'state_transition',
  'human_confirm',
  'withdraw',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export function isEventType(value: string): value is EventType {
  return (EVENT_TYPES as readonly string[]).includes(value);
}

export type EventRecord = {
  seq: number;
  runId: string;
  at: string;
  type: EventType;
  node: string;
  actor: string;
  code: string;
  detail: string;
  retryCount: number;
};

export type AppendEventInput = Omit<EventRecord, 'seq' | 'at'> & { at?: string };

export type EventQuery = {
  runId?: string;
  /** 仅返回早于该游标（seq < before）的事件。 */
  before?: string | number;
  limit?: number;
  order?: 'desc' | 'asc';
};

export type EventPage = {
  events: EventRecord[];
  nextBefore: string | null;
  hasMore: boolean;
};

const CREATE_SQL = `CREATE TABLE IF NOT EXISTS run_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  at TEXT NOT NULL,
  type TEXT NOT NULL,
  node TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT '',
  code TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  retry_count INTEGER NOT NULL DEFAULT 0
)`;

const INDEX_SQL = 'CREATE INDEX IF NOT EXISTS idx_run_events_run_seq ON run_events(run_id, seq)';

function rowToRecord(row: Record<string, unknown>): EventRecord {
  return {
    seq: Number(row.seq),
    runId: String(row.run_id),
    at: String(row.at),
    type: String(row.type) as EventType,
    node: String(row.node),
    actor: String(row.actor),
    code: String(row.code),
    detail: String(row.detail),
    retryCount: Number(row.retry_count),
  };
}

function parseBefore(before: string | number): number {
  const n = typeof before === 'number' ? before : Number(before);
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`INVALID_CURSOR: before=${String(before)}`);
  }
  return n;
}

/** 事件链存储：追加写 + 按 run 过滤的 before 游标分页查询。 */
export class EventStore {
  private readonly db: DatabaseSyncType;

  constructor(dbPath = ':memory:') {
    this.db = new DatabaseSync(dbPath);
    this.db.exec(CREATE_SQL);
    this.db.exec(INDEX_SQL);
  }

  append(input: AppendEventInput): EventRecord {
    if (!isEventType(input.type)) {
      throw new Error(`UNKNOWN_EVENT_TYPE: ${input.type}`);
    }
    const at = input.at ?? new Date().toISOString();
    const result = this.db
      .prepare(
        `INSERT INTO run_events (run_id, at, type, node, actor, code, detail, retry_count)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.runId,
        at,
        input.type,
        input.node,
        input.actor ?? '',
        input.code ?? '',
        input.detail ?? '',
        input.retryCount ?? 0
      );
    return {
      seq: Number(result.lastInsertRowid),
      runId: input.runId,
      at,
      type: input.type,
      node: input.node,
      actor: input.actor ?? '',
      code: input.code ?? '',
      detail: input.detail ?? '',
      retryCount: input.retryCount ?? 0,
    };
  }

  /** 按 before 游标分页；limit 上限 200，防止一次拉爆内存。 */
  query(options: EventQuery = {}): EventPage {
    const limit = Math.min(Math.max(Math.floor(options.limit ?? 20), 1), 200);
    const order = options.order ?? 'desc';
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (options.runId !== undefined && options.runId !== '') {
      clauses.push('run_id = ?');
      params.push(options.runId);
    }
    if (options.before !== undefined && options.before !== '') {
      clauses.push('seq < ?');
      params.push(parseBefore(options.before));
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const dir = order === 'asc' ? 'ASC' : 'DESC';
    // 多取 1 条判断 hasMore，不额外 COUNT。
    const rows = this.db
      .prepare(`SELECT * FROM run_events ${where} ORDER BY seq ${dir} LIMIT ?`)
      .all(...params, limit + 1) as Record<string, unknown>[];
    const hasMore = rows.length > limit;
    const events = rows.slice(0, limit).map(rowToRecord);
    const last = events[events.length - 1];
    return {
      events,
      nextBefore: hasMore && last ? String(last.seq) : null,
      hasMore,
    };
  }

  close(): void {
    this.db.close();
  }
}

/** 逐页回溯到最早事件：返回按时间先后排列的完整事件链。 */
export function collectAllEvents(store: EventStore, runId: string, pageSize = 5): EventRecord[] {
  const pages: EventRecord[] = [];
  let before: string | undefined;
  for (;;) {
    const page = store.query({ runId, before, limit: pageSize, order: 'desc' });
    pages.push(...page.events);
    if (!page.hasMore || page.nextBefore === null) {
      break;
    }
    before = page.nextBefore;
  }
  return pages.reverse();
}
