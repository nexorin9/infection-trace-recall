/**
 * 审计事件链 SQLite 落库与事务边界（状态与审计同成同败）。
 *
 * 对接 src/trace/events.ts 的事件模型与 before 游标分页语义：
 * 事件按单调递增 seq 追加写；before 返回 seq < before 的更早事件，默认倒序 limit 条，
 * nextBefore 取本页最后一条 seq，翻页稳定不重不漏。
 * 状态推进（runs.state）与审计写入（run_events）必须在同一事务内完成：
 * 任一失败整体回滚，不允许出现「状态变了但没审计」。
 * 事件字段与详情不落 PHI（姓名 / 身份证号 / 住院号）。
 */

import { LEGAL_TRANSITIONS, type RunState } from '../trace/node-state.js';
import { isEventType, type AppendEventInput, type EventPage, type EventQuery, type EventRecord } from '../trace/events.js';
import type { StoreDb } from './schema.js';

export const FORBIDDEN_PHI_FIELDS = [
  'patient_name',
  'name',
  'id_card',
  'idcard',
  'admission_no',
  'phone',
  'address',
  '姓名',
  '身份证号',
  '住院号',
] as const;

const ID_CARD_PATTERN = /[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx]/u;
const PHI_LABEL_PATTERN = /(?:patient_name|id_card|admission_no|姓名|身份证号|住院号)\s*[:：=]/iu;

/** 拒绝 PHI 字段与 PHI 文本进入审计事件；业务只可写案号、节点、原因码、摘要。 */
export function assertNoPhiFields(input: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(input)) {
    const normalized = key.toLowerCase();
    if ((FORBIDDEN_PHI_FIELDS as readonly string[]).some((f) => f.toLowerCase() === normalized)) {
      throw new Error(`PHI_FORBIDDEN_FIELD: ${key}`);
    }
    if (typeof value === 'string') {
      if (ID_CARD_PATTERN.test(value)) {
        throw new Error(`PHI_FORBIDDEN_VALUE: ${key} 含身份证号`);
      }
      if (PHI_LABEL_PATTERN.test(value)) {
        throw new Error(`PHI_FORBIDDEN_VALUE: ${key} 含 PHI 标签`);
      }
    }
  }
}

function rowToRecord(row: Record<string, unknown>): EventRecord {
  return {
    seq: Number(row.seq),
    runId: String(row.run_id),
    at: String(row.at),
    type: String(row.type) as EventRecord['type'],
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

export type StateAuditTx = {
  /** 推进 run 状态并校验状态机合法性。 */
  advanceState(runId: string, nextState: RunState, meta?: { caseNo?: string; chainVersion?: string; at?: string }): void;
  /** 追加一条节点级审计事件。 */
  appendEvent(input: AppendEventInput): EventRecord;
  /** 写入节点回执明细（与状态、审计同事务）。 */
  upsertNode(runId: string, node: string, acceptance: string, application: string, reasonCode?: string, value?: string): void;
};

/** 在单个 SQLite 事务内执行状态推进 + 审计写入；任一异常整体回滚。 */
export function runStateAudit<T>(db: StoreDb, work: (tx: StateAuditTx) => T): T {
  const tx: StateAuditTx = {
    advanceState(runId, nextState, meta = {}) {
      const at = meta.at ?? new Date().toISOString();
      const row = db.prepare('SELECT state FROM runs WHERE run_id = ?').get(runId) as { state: string } | undefined;
      const current = (row?.state ?? 'received') as RunState;
      if (current !== nextState && !(LEGAL_TRANSITIONS[current] ?? []).includes(nextState)) {
        throw new Error(`ILLEGAL_STATE_TRANSITION: ${current} → ${nextState}`);
      }
      if (row) {
        db.prepare('UPDATE runs SET state = ? WHERE run_id = ?').run(nextState, runId);
      } else {
        db.prepare('INSERT INTO runs (run_id, case_no, chain_version, state, created_at) VALUES (?, ?, ?, ?, ?)').run(
          runId,
          meta.caseNo ?? '',
          meta.chainVersion ?? 'v1',
          nextState,
          at
        );
      }
    },
    appendEvent(input) {
      assertNoPhiFields(input as unknown as Record<string, unknown>);
      if (!isEventType(input.type)) {
        throw new Error(`UNKNOWN_EVENT_TYPE: ${input.type}`);
      }
      const at = input.at ?? new Date().toISOString();
      const result = db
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
    },
    upsertNode(runId, node, acceptance, application, reasonCode = '', value = '') {
      assertNoPhiFields({ node, acceptance, application, reasonCode, value });
      db.prepare(
        `INSERT INTO run_nodes (run_id, node, acceptance, application, reason_code, value)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(run_id, node) DO UPDATE SET
           acceptance = excluded.acceptance,
           application = excluded.application,
           reason_code = excluded.reason_code,
           value = excluded.value`
      ).run(runId, node, acceptance, application, reasonCode, value);
    },
  };

  db.exec('BEGIN IMMEDIATE');
  try {
    const value = work(tx);
    db.exec('COMMIT');
    return value;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export type StateAdvanceWithAuditInput = {
  runId: string;
  caseNo: string;
  chainVersion: string;
  nextState: RunState;
  event: AppendEventInput;
  at?: string;
};

/** 常用组合：一次事务内完成状态推进 + 审计事件落库。 */
export function advanceStateWithAudit(db: StoreDb, input: StateAdvanceWithAuditInput): EventRecord {
  return runStateAudit(db, (tx) => {
    tx.advanceState(input.runId, input.nextState, {
      caseNo: input.caseNo,
      chainVersion: input.chainVersion,
      at: input.at,
    });
    return tx.appendEvent({ ...input.event, runId: input.runId, at: input.event.at ?? input.at });
  });
}

/** 按 run + before 游标分页查询（与 src/trace/events.ts 语义一致）。 */
export function queryStoredEvents(db: StoreDb, query: EventQuery = {}): EventPage {
  const limit = Math.min(Math.max(Math.floor(query.limit ?? 20), 1), 200);
  const order = query.order ?? 'desc';
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (query.runId !== undefined && query.runId !== '') {
    clauses.push('run_id = ?');
    params.push(query.runId);
  }
  if (query.before !== undefined && query.before !== '') {
    clauses.push('seq < ?');
    params.push(parseBefore(query.before));
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const dir = order === 'asc' ? 'ASC' : 'DESC';
  const rows = db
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

/** 逐页回溯完整事件链（按时间先后排列）。 */
export function collectStoredEvents(db: StoreDb, runId: string, pageSize = 5): EventRecord[] {
  const pages: EventRecord[] = [];
  let before: string | undefined;
  for (;;) {
    const page = queryStoredEvents(db, { runId, before, limit: pageSize, order: 'desc' });
    pages.push(...page.events);
    if (!page.hasMore || page.nextBefore === null) break;
    before = page.nextBefore;
  }
  return pages.reverse();
}
