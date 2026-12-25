/**
 * 清单与事件链导出：CSV（UTF-8 BOM，便于 Excel 直接打开）+ JSON。
 * 导出内容不含 PHI 字段（姓名 / 身份证号 / 住院号），仅含案号、节点、回执、原因码与证据行号。
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { collectStoredEvents } from '../store/audit.js';
import { assertMonth, type StoreDb } from '../store/schema.js';

export const UTF8_BOM = '\uFEFF';

export type ExportKind = 'inventory' | 'events' | 'ledger';

export type ExportFile = {
  fileName: string;
  content: string;
  mimeType: 'text/csv; charset=utf-8' | 'application/json; charset=utf-8';
};

export function escapeCsvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/u.test(text)) {
    return `"${text.replace(/"/gu, '""')}"`;
  }
  return text;
}

function csvRows(rows: Array<Array<unknown>>): string {
  return UTF8_BOM + rows.map((row) => row.map(escapeCsvCell).join(',')).join('\r\n') + '\r\n';
}

/** 召回清单 CSV（可限定单个 run_id）。 */
export function exportInventoryCsv(db: StoreDb, runId?: string): string {
  const header = ['run_id', 'case_no', 'state', 'node', 'acceptance', 'application', 'reason_code', 'value'];
  const rows: Array<Array<unknown>> = [header];
  const sql = runId
    ? `SELECT r.run_id, r.case_no, r.state, n.node, n.acceptance, n.application, n.reason_code, n.value
       FROM runs r LEFT JOIN run_nodes n ON n.run_id = r.run_id
       WHERE r.run_id = ?
       ORDER BY r.run_id, n.node`
    : `SELECT r.run_id, r.case_no, r.state, n.node, n.acceptance, n.application, n.reason_code, n.value
       FROM runs r LEFT JOIN run_nodes n ON n.run_id = r.run_id
       ORDER BY r.run_id, n.node`;
  const data = (runId ? db.prepare(sql).all(runId) : db.prepare(sql).all()) as Array<Record<string, unknown>>;
  for (const row of data) {
    rows.push(header.map((col) => row[col] ?? ''));
  }
  return csvRows(rows);
}

/** 事件链 JSON（按时间先后排列，含 seq 与 before 游标所需字段）。 */
export function exportEventsJson(db: StoreDb, runId: string, pageSize = 50): string {
  return JSON.stringify(
    {
      runId,
      exportedAt: new Date().toISOString(),
      events: collectStoredEvents(db, runId, pageSize),
    },
    null,
    2
  ) + '\n';
}

/** 按月分区台账 CSV。 */
export function exportLedgerCsv(db: StoreDb, month: string): string {
  const ym = assertMonth(month);
  const table = `cssd_ledger_${ym}`;
  const exists = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  if (!exists) return csvRows([['month', 'lot_no', 'sterilizer_id', 'sterilize_date', 'issued_or_no', 'issued_at', 'source_file', 'line_no']]);
  const header = ['month', 'lot_no', 'sterilizer_id', 'sterilize_date', 'issued_or_no', 'issued_at', 'source_file', 'line_no'];
  const rows: Array<Array<unknown>> = [header];
  const data = db.prepare(`SELECT ${header.join(', ')} FROM ${table} ORDER BY line_no`).all() as Array<Record<string, unknown>>;
  for (const row of data) rows.push(header.map((col) => row[col] ?? ''));
  return csvRows(rows);
}

/** 生成导出文件对象并落盘。 */
export function writeExport(
  dir: string,
  db: StoreDb,
  kind: ExportKind,
  options: { runId?: string; month?: string } = {}
): ExportFile {
  if (kind === 'inventory') {
    const fileName = options.runId ? `inventory-${options.runId}.csv` : 'inventory-all.csv';
    const content = exportInventoryCsv(db, options.runId);
    writeFileSync(join(dir, fileName), content, 'utf8');
    return { fileName, content, mimeType: 'text/csv; charset=utf-8' };
  }
  if (kind === 'events') {
    const runId = options.runId ?? '';
    const fileName = `events-${runId || 'all'}.json`;
    const content = exportEventsJson(db, runId);
    writeFileSync(join(dir, fileName), content, 'utf8');
    return { fileName, content, mimeType: 'application/json; charset=utf-8' };
  }
  const month = options.month ?? '';
  const fileName = `ledger-${month}.csv`;
  const content = exportLedgerCsv(db, month);
  writeFileSync(join(dir, fileName), content, 'utf8');
  return { fileName, content, mimeType: 'text/csv; charset=utf-8' };
}
