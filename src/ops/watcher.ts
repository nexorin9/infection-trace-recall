/**
 * CSSD 投递目录 watcher + 月度增量入库（10 万行级流式导入）。
 *
 * 增量判定：按 (文件名, 大小, mtime, sha256) 四元组判断是否已入库，同文件重复投递不重复入库；
 * 大批量导入：按 64KB 块流式解码 + 500 行/事务批量写入，内存峰值不随行数线性增长；
 * 脏数据显式失败：截断行 / 缺列 / 缺必需键整体拒绝入库（事务回滚）并记失败行，不部分入库。
 */

import { createHash } from 'node:crypto';
import { createReadStream, closeSync, openSync, readSync, readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

import iconv from 'iconv-lite';

import { normalizeDate, normalizeLotNo, normalizeSterilizerId, toHalfWidth } from '../keys/normalize.js';
import {
  COLUMN_ALIASES,
  REQUIRED_COLUMNS,
  parseCsvLine,
  type LedgerColumn,
} from '../sources/cssd-drop.js';
import { ensureMonthlyPartition, type StoreDb } from '../store/schema.js';

export type FileFingerprint = {
  fileName: string;
  size: number;
  mtimeMs: number;
  sha256: string;
};

export type FailedImportRow = {
  lineNo: number;
  code: string;
  message: string;
};

export type ImportResult =
  | { status: 'imported'; fingerprint: FileFingerprint; rowCount: number; durationMs: number; rowsPerSec: number; failedRows: FailedImportRow[] }
  | { status: 'duplicate'; fingerprint: FileFingerprint; rowCount: 0; durationMs: number; rowsPerSec: 0; failedRows: FailedImportRow[] }
  | { status: 'rejected'; fingerprint: FileFingerprint; rowCount: 0; durationMs: number; rowsPerSec: 0; failedRows: FailedImportRow[]; reason: string };

const READ_CHUNK_BYTES = 64 * 1024;
const INSERT_BATCH = 500;
const MAX_RECORDED_FAILED_ROWS = 200;

class ImportRejectedError extends Error {
  readonly failedRows: FailedImportRow[];

  constructor(reason: string, failedRows: FailedImportRow[]) {
    super(reason);
    this.name = 'ImportRejectedError';
    this.failedRows = failedRows;
  }
}

/** 流式计算文件 SHA-256（不整文件读入内存）。 */
export async function computeFileFingerprint(filePath: string): Promise<FileFingerprint> {
  const stat = statSync(filePath);
  const hash = createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(filePath, { highWaterMark: READ_CHUNK_BYTES });
    stream.on('data', (chunk) => hash.update(chunk as Buffer));
    stream.on('error', reject);
    stream.on('end', () => resolve());
  });
  return {
    fileName: basename(filePath),
    size: stat.size,
    mtimeMs: Math.floor(stat.mtimeMs),
    sha256: hash.digest('hex'),
  };
}

function detectEncoding(filePath: string): 'utf-8' | 'gb18030' {
  const fd = openSync(filePath, 'r');
  try {
    const sample = Buffer.alloc(Math.min(4096, statSync(filePath).size));
    const read = readSync(fd, sample, 0, sample.length, 0);
    if (read >= 3 && sample[0] === 0xef && sample[1] === 0xbb && sample[2] === 0xbf) {
      return 'utf-8';
    }
    const decoded = iconv.decode(sample.subarray(0, read), 'utf-8');
    if (decoded.includes('\ufffd')) return 'gb18030';
    return 'utf-8';
  } finally {
    closeSync(fd);
  }
}

const ALIAS_LOOKUP: Map<string, LedgerColumn> = (() => {
  const map = new Map<string, LedgerColumn>();
  for (const [column, aliases] of Object.entries(COLUMN_ALIASES) as [LedgerColumn, string[]][]) {
    for (const alias of aliases) {
      map.set(toHalfWidth(alias).value.replace(/\s+/gu, '').toLowerCase(), column);
    }
  }
  return map;
})();

function mapHeader(fields: string[]): Map<LedgerColumn, number> {
  const index = new Map<LedgerColumn, number>();
  fields.forEach((cell, idx) => {
    const key = toHalfWidth(cell).value.replace(/\s+/gu, '').toLowerCase();
    const column = ALIAS_LOOKUP.get(key);
    if (column && !index.has(column)) index.set(column, idx);
  });
  return index;
}

async function* readLines(filePath: string, encoding: 'utf-8' | 'gb18030'): AsyncGenerator<string> {
  const decoder = iconv.getDecoder(encoding);
  let remainder = '';
  for await (const chunk of createReadStream(filePath, { highWaterMark: READ_CHUNK_BYTES })) {
    remainder += decoder.write(chunk as Buffer);
    const lines = remainder.split(/\r?\n/u);
    remainder = lines.pop() ?? '';
    for (const line of lines) yield line;
  }
  remainder += decoder.end();
  if (remainder.length > 0) yield remainder;
}

/** 逐行解析并检查严格性；返回行回调，以便调用方流式批量写入。 */
async function scanLedger(
  filePath: string,
  onRow: (row: {
    month: string;
    lotNo: string;
    sterilizerId: string;
    sterilizeDate: string;
    issuedOrNo: string;
    issuedAt: string;
    lineNo: number;
    rawLine: string;
  }) => void
): Promise<{ rowCount: number; failedRows: FailedImportRow[] }> {
  const encoding = detectEncoding(filePath);
  const failedRows: FailedImportRow[] = [];
  const addFailure = (lineNo: number, code: string, message: string): void => {
    if (failedRows.length < MAX_RECORDED_FAILED_ROWS) failedRows.push({ lineNo, code, message });
  };
  let header: Map<LedgerColumn, number> | undefined;
  let lineNo = 0;
  let rowCount = 0;

  for await (const line of readLines(filePath, encoding)) {
    lineNo += 1;
    if (!header) {
      if (line.trim().length === 0) continue;
      const parsed = parseCsvLine(line);
      if (parsed.truncated) {
        addFailure(lineNo, 'HEADER_NOT_FOUND', '表头行被截断');
        break;
      }
      header = mapHeader(parsed.fields);
      const missing = REQUIRED_COLUMNS.filter((col) => !header!.has(col));
      if (missing.length > 0) {
        addFailure(lineNo, 'COLUMN_MISSING', `台账缺少必需列: ${missing.join(', ')}`);
      }
      continue;
    }
    if (line.trim().length === 0) continue;
    if (failedRows.some((f) => f.code === 'COLUMN_MISSING')) continue;

    const parsed = parseCsvLine(line);
    if (parsed.truncated) {
      addFailure(lineNo, 'ROW_TRUNCATED', `第 ${lineNo} 行被截断`);
      continue;
    }
    if (parsed.fields.length < header.size) {
      addFailure(lineNo, 'ROW_TRUNCATED', `第 ${lineNo} 行字段数少于表头`);
      continue;
    }
    if (parsed.fields.length > header.size) {
      addFailure(lineNo, 'ROW_OVERFLOW', `第 ${lineNo} 行字段数超过表头`);
      continue;
    }
    const get = (col: LedgerColumn): string => {
      const idx = header!.get(col);
      return idx === undefined ? '' : (parsed.fields[idx] ?? '').trim();
    };
    const lot = normalizeLotNo(get('lot_no'));
    const sterilizer = normalizeSterilizerId(get('sterilizer_id'));
    const date = normalizeDate(get('sterilize_date'));
    const issuedOrNo = get('issued_or_no');
    const rowIssues: string[] = [];
    if (lot.error) rowIssues.push(lot.error);
    if (sterilizer.normalized.length === 0) rowIssues.push('KEY_INCOMPLETE: 缺少 sterilizer_id');
    if (date.error || !date.iso) rowIssues.push(date.error ?? 'KEY_INCOMPLETE: 缺少 sterilize_date');
    if (issuedOrNo.length === 0) rowIssues.push('KEY_INCOMPLETE: 缺少 issued_or_no');
    if (rowIssues.length > 0) {
      addFailure(lineNo, 'KEY_INCOMPLETE', rowIssues.join('; '));
      continue;
    }
    const iso = date.iso as string;
    onRow({
      month: iso.slice(0, 7).replace('-', ''),
      lotNo: lot.normalized,
      sterilizerId: sterilizer.normalized,
      sterilizeDate: iso,
      issuedOrNo,
      issuedAt: get('issued_at'),
      lineNo,
      rawLine: line,
    });
    rowCount += 1;
  }
  if (!header) {
    addFailure(1, 'HEADER_NOT_FOUND', '未找到台账表头');
  }
  return { rowCount, failedRows };
}

export class CssdDropWatcher {
  private readonly db: StoreDb;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(db: StoreDb) {
    this.db = db;
  }

  /** 单文件增量入库：同指纹重复投递直接跳过；脏文件整体拒绝并留失败行记录。 */
  async importFile(filePath: string): Promise<ImportResult> {
    const started = Date.now();
    const fingerprint = await computeFileFingerprint(filePath);
    const existing = this.db
      .prepare('SELECT status FROM cssd_imports WHERE file_name = ? AND size = ? AND mtime_ms = ? AND sha256 = ?')
      .get(fingerprint.fileName, fingerprint.size, fingerprint.mtimeMs, fingerprint.sha256) as
      | { status: string }
      | undefined;
    if (existing?.status === 'imported') {
      return { status: 'duplicate', fingerprint, rowCount: 0, durationMs: Date.now() - started, rowsPerSec: 0, failedRows: [] };
    }

    const createdPartitions = new Set<string>();
    const monthCounts = new Map<string, number>();
    let readyRows: Array<{
      month: string;
      lotNo: string;
      sterilizerId: string;
      sterilizeDate: string;
      issuedOrNo: string;
      issuedAt: string;
      lineNo: number;
      rawLine: string;
    }> = [];
    let rowCount = 0;

    const flush = (): void => {
      if (readyRows.length === 0) return;
      for (const row of readyRows) {
        if (!createdPartitions.has(row.month)) {
          ensureMonthlyPartition(this.db, row.month);
          createdPartitions.add(row.month);
        }
        const insert = this.db.prepare(
          `INSERT INTO cssd_ledger_${row.month}
            (month, lot_no, sterilizer_id, sterilize_date, issued_or_no, issued_at, source_file, line_no, raw_line)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        insert.run(
          row.month,
          row.lotNo,
          row.sterilizerId,
          row.sterilizeDate,
          row.issuedOrNo,
          row.issuedAt,
          fingerprint.fileName,
          row.lineNo,
          row.rawLine
        );
        monthCounts.set(row.month, (monthCounts.get(row.month) ?? 0) + 1);
      }
      readyRows = [];
    };

    try {
      this.db.exec('BEGIN IMMEDIATE');
      const scan = await scanLedger(filePath, (row) => {
        readyRows.push(row);
        if (readyRows.length >= INSERT_BATCH) {
          flush();
        }
      });
      rowCount = scan.rowCount;
      flush();
      if (scan.failedRows.length > 0) {
        throw new ImportRejectedError('DIRTY_LEDGER_REJECTED', scan.failedRows);
      }
      for (const [month, count] of monthCounts) {
        this.db.prepare('UPDATE cssd_partitions SET row_count = row_count + ? WHERE month = ?').run(count, month);
      }
      this.db
        .prepare(
          `INSERT INTO cssd_imports (file_name, size, mtime_ms, sha256, status, row_count, failed_rows_json, imported_at)
           VALUES (?, ?, ?, ?, 'imported', ?, '[]', ?)`
        )
        .run(fingerprint.fileName, fingerprint.size, fingerprint.mtimeMs, fingerprint.sha256, rowCount, new Date().toISOString());
      this.db.exec('COMMIT');
      const durationMs = Math.max(1, Date.now() - started);
      return { status: 'imported', fingerprint, rowCount, durationMs, rowsPerSec: Math.round((rowCount / durationMs) * 1000), failedRows: [] };
    } catch (err) {
      this.db.exec('ROLLBACK');
      const failedRows = err instanceof ImportRejectedError ? err.failedRows : [
        { lineNo: 0, code: 'BUSINESS_ERROR', message: String(err) },
      ];
      const reason = err instanceof ImportRejectedError ? 'DIRTY_LEDGER_REJECTED' : 'IMPORT_FAILED';
      // 失败记录单独落库，便于值班人员按失败行追查，不影响业务表。
      this.db
        .prepare(
          `INSERT OR REPLACE INTO cssd_imports (file_name, size, mtime_ms, sha256, status, row_count, failed_rows_json, imported_at)
           VALUES (?, ?, ?, ?, 'rejected', 0, ?, ?)`
        )
        .run(
          fingerprint.fileName,
          fingerprint.size,
          fingerprint.mtimeMs,
          fingerprint.sha256,
          JSON.stringify(failedRows),
          new Date().toISOString()
        );
      return { status: 'rejected', fingerprint, rowCount: 0, durationMs: Date.now() - started, rowsPerSec: 0, failedRows, reason };
    }
  }

  /** 扫描投递目录一次，按文件名顺序处理所有新文件。 */
  async pollOnce(dropDir: string): Promise<ImportResult[]> {
    const files = readdirSync(dropDir)
      .filter((name) => name.toLowerCase().endsWith('.csv'))
      .sort();
    const results: ImportResult[] = [];
    for (const name of files) {
      const full = join(dropDir, name);
      if (!statSync(full).isFile()) continue;
      results.push(await this.importFile(full));
    }
    return results;
  }

  /** 常驻轮询；与 daemon 的优雅停机配合。 */
  start(dropDir: string, intervalMs = 5000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.pollOnce(dropDir).catch(() => undefined);
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}
