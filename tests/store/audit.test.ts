/**
 * 任务 42：审计事件链落库与事务边界验证。
 * 断言：注入失败后状态与事件均未变 / 分页不重不漏 / 不落 PHI 字段。
 */

import { describe, expect, it } from 'vitest';

import {
  FORBIDDEN_PHI_FIELDS,
  advanceStateWithAudit,
  assertNoPhiFields,
  collectStoredEvents,
  queryStoredEvents,
  runStateAudit,
} from '../../src/store/audit.js';
import { createStoreDb, migrate, type StoreDb } from '../../src/store/schema.js';

function freshDb(): StoreDb {
  const db = createStoreDb(':memory:');
  migrate(db);
  return db;
}

function stateOf(db: StoreDb, runId: string): string | undefined {
  const row = db.prepare('SELECT state FROM runs WHERE run_id = ?').get(runId) as { state: string } | undefined;
  return row?.state;
}

function eventCount(db: StoreDb): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM run_events').get() as { n: number }).n;
}

describe('store/audit 事务边界：状态与审计同成同败', () => {
  it('成功时状态与事件同时落库', () => {
    const db = freshDb();
    const event = advanceStateWithAudit(db, {
      runId: 'RUN-A',
      caseNo: 'CASE-1',
      chainVersion: 'v1',
      nextState: 'tracing',
      event: { runId: 'RUN-A', type: 'state_transition', node: 'case', actor: 'system', code: 'OK', detail: '开始追溯' },
    });
    expect(event.seq).toBe(1);
    expect(event.type).toBe('state_transition');
    expect(stateOf(db, 'RUN-A')).toBe('tracing');
    expect(eventCount(db)).toBe(1);
    db.close();
  });

  it('注入失败后状态与事件均未变（状态推进 + 审计写入整体回滚）', () => {
    const db = freshDb();
    advanceStateWithAudit(db, {
      runId: 'RUN-B',
      caseNo: 'CASE-2',
      chainVersion: 'v1',
      nextState: 'tracing',
      event: { runId: 'RUN-B', type: 'state_transition', node: 'case', actor: 'system', code: 'OK', detail: '开始' },
    });
    const beforeState = stateOf(db, 'RUN-B');
    const beforeCount = eventCount(db);

    expect(() =>
      runStateAudit(db, (tx) => {
        tx.advanceState('RUN-B', 'traced_all');
        tx.appendEvent({
          runId: 'RUN-B',
          type: 'application_ack',
          node: 'batch',
          actor: 'system',
          code: 'OK',
          detail: '拿到应用级回执',
        });
        throw new Error('INJECTED_OUTBOUND_FAILURE');
      })
    ).toThrow('INJECTED_OUTBOUND_FAILURE');

    expect(stateOf(db, 'RUN-B')).toBe(beforeState);
    expect(eventCount(db)).toBe(beforeCount);
    expect((db.prepare('SELECT COUNT(*) AS n FROM run_nodes').get() as { n: number }).n).toBe(0);
    db.close();
  });

  it('非法状态跃迁被拒绝且不改变状态与事件', () => {
    const db = freshDb();
    expect(() =>
      runStateAudit(db, (tx) => {
        tx.advanceState('RUN-C', 'reported', { caseNo: 'CASE-3' });
        tx.appendEvent({ runId: 'RUN-C', type: 'state_transition', node: 'case', actor: 'nurse', code: 'OK', detail: '越过确认' });
      })
    ).toThrow('ILLEGAL_STATE_TRANSITION');
    expect(stateOf(db, 'RUN-C')).toBeUndefined();
    expect(eventCount(db)).toBe(0);
    db.close();
  });
});

describe('store/audit 事件查询端口：before 游标分页', () => {
  it('20 条事件每页 6 条翻页不重不漏，与任务 23 语义一致', () => {
    const db = freshDb();
    runStateAudit(db, (tx) => {
      tx.advanceState('RUN-D', 'tracing', { caseNo: 'CASE-4' });
      for (let i = 1; i <= 20; i += 1) {
        tx.appendEvent({
          runId: 'RUN-D',
          type: 'fetch_request',
          node: 'batch',
          actor: 'system',
          code: `C${i}`,
          detail: `step-${i}`,
        });
      }
    });

    const seen: number[] = [];
    let before: string | undefined;
    let pages = 0;
    for (;;) {
      const page = queryStoredEvents(db, { runId: 'RUN-D', before, limit: 6, order: 'desc' });
      pages += 1;
      seen.push(...page.events.map((e) => e.seq));
      if (!page.hasMore || page.nextBefore === null) break;
      before = page.nextBefore;
    }
    expect(pages).toBe(4);
    expect(seen).toEqual([20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
    expect(new Set(seen).size).toBe(seen.length);

    const chain = collectStoredEvents(db, 'RUN-D', 5);
    expect(chain.map((e) => e.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(chain[0]?.type).toBe('fetch_request');
    expect(chain[19]?.detail).toBe('step-20');
    db.close();
  });

  it('非法的 before 游标直接拒绝', () => {
    const db = freshDb();
    expect(() => queryStoredEvents(db, { before: '-1' })).toThrow('INVALID_CURSOR');
    expect(() => queryStoredEvents(db, { before: 'abc' })).toThrow('INVALID_CURSOR');
    db.close();
  });
});

describe('store/audit 不落 PHI 字段', () => {
  it('run_events 表结构不含姓名/身份证号/住院号字段', () => {
    const db = freshDb();
    const columns = (db.prepare('PRAGMA table_info(run_events)').all() as Array<{ name: string }>).map((r) => r.name);
    expect(columns).toEqual(['seq', 'run_id', 'at', 'type', 'node', 'actor', 'code', 'detail', 'retry_count']);
    for (const phi of FORBIDDEN_PHI_FIELDS) {
      expect(columns.map((c) => c.toLowerCase())).not.toContain(phi.toLowerCase());
    }
    db.close();
  });

  it('PHI 字段或身份证号文本入审计直接拒绝并回滚状态', () => {
    const db = freshDb();
    expect(() => assertNoPhiFields({ patient_name: '张三' })).toThrow('PHI_FORBIDDEN_FIELD');
    expect(() => assertNoPhiFields({ detail: '身份证号：110101199003071234' })).toThrow('PHI_FORBIDDEN_VALUE');
    expect(() => assertNoPhiFields({ detail: '住院号=123456' })).toThrow('PHI_FORBIDDEN_VALUE');

    expect(() =>
      runStateAudit(db, (tx) => {
        tx.advanceState('RUN-E', 'tracing', { caseNo: 'CASE-5' });
        tx.appendEvent({
          runId: 'RUN-E',
          type: 'human_confirm',
          node: 'case',
          actor: 'nurse',
          code: 'OK',
          detail: '身份证号：110101199003071234',
        });
      })
    ).toThrow('PHI_FORBIDDEN_VALUE');
    expect(stateOf(db, 'RUN-E')).toBeUndefined();
    expect(eventCount(db)).toBe(0);
    db.close();
  });
});
