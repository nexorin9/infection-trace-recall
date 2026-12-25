/**
 * 任务 46：定时巡检 + 清单导出验证。
 * 断言：三类巡检各有触发用例 + 日报卡片含漏报率与 Top 原因码 + 导出 CSV 带 UTF-8 BOM。
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { escapeCsvCell, exportEventsJson, exportInventoryCsv, exportLedgerCsv, writeExport } from '../../src/ops/exporter.js';
import { runPatrol } from '../../src/ops/patrol.js';
import { advanceStateWithAudit } from '../../src/store/audit.js';
import { createStoreDb, ensureMonthlyPartition, migrate, type StoreDb } from '../../src/store/schema.js';

const NOW = Date.parse('2024-03-10T12:00:00.000Z');

function seededDb(): StoreDb {
  const db = createStoreDb(':memory:');
  migrate(db);
  const old = new Date(NOW - 2 * 60 * 60 * 1000).toISOString();
  const fresh = new Date(NOW - 5 * 60 * 1000).toISOString();

  // 1) 待护士长确认且超时
  db.prepare('INSERT INTO runs (run_id, case_no, chain_version, state, created_at) VALUES (?, ?, ?, ?, ?)').run(
    'RUN-CONFIRM', 'CASE-1', 'v1', 'awaiting_confirm', old
  );
  // 2) 在 pending 队列的节点
  db.prepare('INSERT INTO runs (run_id, case_no, chain_version, state, created_at) VALUES (?, ?, ?, ?, ?)').run(
    'RUN-PENDING', 'CASE-2', 'v1', 'tracing', fresh
  );
  db.prepare(
    'INSERT INTO run_nodes (run_id, node, acceptance, application, reason_code, value) VALUES (?, ?, ?, ?, ?, ?)'
  ).run('RUN-PENDING', 'batch', 'accepted', 'pending', 'TIMEOUT', '');
  // 3) 已确认但超时未上报
  db.prepare('INSERT INTO runs (run_id, case_no, chain_version, state, created_at) VALUES (?, ?, ?, ?, ?)').run(
    'RUN-OVERDUE', 'CASE-3', 'v1', 'confirmed', old
  );
  // 未关联节点 Top 原因码
  db.prepare(
    'INSERT INTO run_nodes (run_id, node, acceptance, application, reason_code, value) VALUES (?, ?, ?, ?, ?, ?)'
  ).run('RUN-PENDING', 'or', 'rejected', '', 'FIELD_MISSING', '');
  db.prepare(
    'INSERT INTO run_nodes (run_id, node, acceptance, application, reason_code, value) VALUES (?, ?, ?, ?, ?, ?)'
  ).run('RUN-OVERDUE', 'case', 'rejected', '', 'FIELD_MISSING', '');
  db.prepare(
    'INSERT INTO run_nodes (run_id, node, acceptance, application, reason_code, value) VALUES (?, ?, ?, ?, ?, ?)'
  ).run('RUN-CONFIRM', 'batch', 'rejected', '', 'KEY_INCOMPLETE', '');

  advanceStateWithAudit(db, {
    runId: 'RUN-CONFIRM',
    caseNo: 'CASE-1',
    chainVersion: 'v1',
    nextState: 'awaiting_confirm',
    at: fresh,
    event: { runId: 'RUN-CONFIRM', type: 'state_transition', node: 'case', actor: 'system', code: 'OK', detail: '待确认', at: fresh },
  });
  return db;
}

describe('ops/patrol 三类巡检', () => {
  it('待确认超时 / pending 节点 / 超时未上报各有触发与升级', () => {
    const db = seededDb();
    const result = runPatrol(db, { nowMs: NOW, confirmTimeoutMs: 600_000, reportTimeoutMs: 3_600_000 });

    expect(result.confirmPending.map((i) => i.runId)).toEqual(['RUN-CONFIRM']);
    expect(result.confirmPending[0]?.escalated).toBe(true);
    expect(result.pendingNodes.map((i) => `${i.runId}:${i.node}:${i.reasonCode}`)).toEqual(['RUN-PENDING:batch:TIMEOUT']);
    expect(result.unreportedOverdue.map((i) => i.runId)).toEqual(['RUN-OVERDUE']);
    expect(result.unreportedOverdue[0]?.escalated).toBe(true);
    expect(result.escalations.map((e) => e.kind).sort()).toEqual(['confirm', 'report']);
    expect(result.escalations.every((e) => e.message.length > 10)).toBe(true);
    db.close();
  });

  it('未超时不升级', () => {
    const db = seededDb();
    const result = runPatrol(db, { nowMs: NOW, confirmTimeoutMs: 10 * 3_600_000, reportTimeoutMs: 10 * 3_600_000 });
    expect(result.escalations).toEqual([]);
    expect(result.confirmPending[0]?.escalated).toBe(false);
    db.close();
  });
});

describe('ops/patrol 日报卡片', () => {
  it('日报头条含漏报率（任务 26）、在办召回数、新增关联台次数与 Top 原因码', () => {
    const db = seededDb();
    const result = runPatrol(db, {
      nowMs: NOW,
      lisChanges: [
        { caseNo: 'CASE-A', specimenNo: 'S1', pathogen: '金黄色葡萄球菌', at: '2024-03-10T01:00:00.000Z' },
        { caseNo: 'CASE-B', specimenNo: 'S2', pathogen: '大肠埃希菌', at: '2024-03-10T02:00:00.000Z' },
      ],
      reportReceipts: [{ caseNo: 'CASE-A', receiptNo: 'R-1', at: '2024-03-10T03:00:00.000Z' }],
      linkedOrCountToday: 17,
    });

    expect(result.dailyDigest.header.title).toBe('院感批次追溯日报');
    const allFields = result.dailyDigest.sections.flatMap((s) => s.fields.map((f) => `${f.label}=${f.value}`));
    expect(allFields).toContain('漏报率=50.00%');
    expect(allFields).toContain('在办召回数=3');
    expect(allFields).toContain('本日新增关联台次数=17');
    expect(result.topReasonCodes[0]).toEqual({ code: 'FIELD_MISSING', count: 2 });
    expect(allFields).toContain('FIELD_MISSING=2 次');
    db.close();
  });

  it('分母为 0 时日报头条写「不可计算」', () => {
    const db = seededDb();
    const result = runPatrol(db, { nowMs: NOW });
    const fields = result.dailyDigest.sections[0]?.fields ?? [];
    expect(fields.some((f) => f.label === '漏报率' && f.value === '不可计算')).toBe(true);
    db.close();
  });
});

describe('ops/exporter 导出格式', () => {
  it('CSV 带 UTF-8 BOM 并正确转义，JSON 导出事件链', () => {
    const db = seededDb();
    const csv = exportInventoryCsv(db);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('run_id,case_no,state,node,acceptance,application,reason_code,value');
    expect(csv).toContain('RUN-PENDING,CASE-2,tracing,batch,accepted,pending,TIMEOUT');

    const json = JSON.parse(exportEventsJson(db, 'RUN-CONFIRM')) as { runId: string; events: Array<{ seq: number }> };
    expect(json.runId).toBe('RUN-CONFIRM');
    expect(json.events).toHaveLength(1);
    expect(json.events[0]?.seq).toBe(1);

    const dir = mkdtempSync(join(tmpdir(), 'cf-export-'));
    ensureMonthlyPartition(db, '202403');
    db.prepare(
      `INSERT INTO cssd_ledger_202403 (month, lot_no, sterilizer_id, sterilize_date, issued_or_no, source_file, line_no, raw_line)
       VALUES ('202403', 'B-20240301-001', 'SSD-A01', '2024-03-01', 'OR-1', 'a.csv', 2, 'raw')`
    ).run();
    const ledger = exportLedgerCsv(db, '202403');
    expect(ledger.startsWith('\uFEFF')).toBe(true);
    expect(ledger).toContain('B-20240301-001');

    const file = writeExport(dir, db, 'inventory', { runId: 'RUN-PENDING' });
    expect(file.mimeType).toBe('text/csv; charset=utf-8');
    expect(readFileSync(join(dir, file.fileName), 'utf8').startsWith('\uFEFF')).toBe(true);
    expect(escapeCsvCell('含,逗号"与\n换行')).toBe('"含,逗号""与\n换行"');

    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
});
