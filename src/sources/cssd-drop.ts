/**
 * 消毒供应室批次台账文件投递解析器（最小路径版本）。
 *
 * 真实场景：消毒供应室每天把灭菌批次台账导出成文件投放到一个目录，院内其他系统
 * 从这个目录取数。导出物从来不是干净的：双表头（标题行 + 分组行 + 列名行）、
 * 合并单元格（Excel 里批次列纵向合并）、GB18030 编码的生僻字、Excel 吃掉的前导零、
 * 重复批次号、末行被截断。
 *
 * 机制同构说明（源产品 → 本产品）：
 * 源产品的私有协议字节流解析器把非法字节序列**拒绝并告警**，而不是静默损坏
 * （`packages/agent/src/bytestream.ts`：非法序列走 `logger.warn` + `throw new Error`，
 * 不让 U+FFFD 混进结果）。本产品把同一条纪律搬到灭菌批次台账：编码认不出、表头找不到、
 * 缺列、末行截断，一律产出带错误码的**显式失败行**，绝不静默丢弃。
 *
 * 说明：这是任务 1 竖切所需的最小可用解析器；任务 12 会在本文件上补齐七类脏形态的
 * 失败路径与契约测试，取数端口（SourcePort）在任务 9 统一定义。
 */

import { readFileSync } from 'node:fs';

import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { makeAnchor, type EvidenceAnchor } from '../keys/evidence.js';
import {
  normalizeDate,
  normalizeLotNo,
  normalizeSterilizerId,
  toHalfWidth,
} from '../keys/normalize.js';
import { decodeBuffer, ERROR_ENCODING } from '../util/encoding.js';
import {
  emptyBundle,
  type CaseTraceBundle,
  type SourceFetchOptions,
  type SourceFetchResult,
  type SourcePort,
} from './contract.js';
import { makeFailedRow, normalizeErrorCode, type FailedRow } from './errors.js';

export { ERROR_ENCODING };

export type LedgerColumn =
  | 'lot_no'
  | 'sterilizer_id'
  | 'sterilize_date'
  | 'sterilizer_operator'
  | 'pack_name'
  | 'pack_spec'
  | 'issued_or_no'
  | 'issued_at'
  | 'case_no'
  | 'case_date'
  | 'dept'
  | 'surgery_name'
  | 'surgery_code'
  | 'incision_type'
  | 'or_no'
  | 'or_start'
  | 'or_end'
  | 'specimen_no'
  | 'pathogen'
  | 'send_date'
  | 'report_date'
  | 'site_desc';

/** 列别名表：换个厂商的导出模板只改这张表，不改代码。 */
export const COLUMN_ALIASES: Record<LedgerColumn, string[]> = {
  lot_no: ['批号', '批次号', '灭菌批号', '批次编号', 'lot', 'lot_no', 'batch_no'],
  sterilizer_id: ['灭菌器编号', '灭菌器', '灭菌设备编号', '设备编号', 'sterilizer_id', 'sterilizer'],
  sterilize_date: ['灭菌日期', '灭菌时间', '批次日期', 'sterilize_date'],
  sterilizer_operator: ['灭菌员', '操作者', '灭菌责任人', 'operator'],
  pack_name: ['器械包名称', '器械包', '包名称', 'pack_name'],
  pack_spec: ['包装规格', '规格', '层数', 'pack_spec'],
  issued_or_no: ['手术台次', '台次号', '领用台次', '手术台次号', 'or_no', 'issued_or_no'],
  issued_at: ['领用时间', '发放时间', '领用日期', 'issued_at'],
  // 同份业务事实经三形态进入时，CSSD 投递表也可能携带病例/手术/微生物扩展列。
  case_no: ['病例号', 'case_no'],
  case_date: ['感染日期', 'case_date'],
  dept: ['科室', 'dept'],
  surgery_name: ['手术名称', 'surgery_name'],
  surgery_code: ['手术编码', 'surgery_code'],
  incision_type: ['切口类型', 'incision_type'],
  or_no: ['手术间台次号', 'or_no_alt'],
  or_start: ['手术开始时间', 'or_start'],
  or_end: ['手术结束时间', 'or_end'],
  specimen_no: ['标本号', 'specimen_no'],
  pathogen: ['病原体', 'pathogen'],
  send_date: ['送检日期', 'send_date'],
  report_date: ['报告日期', 'report_date'],
  site_desc: ['感染部位描述', 'site_desc'],
};

/** 缺少任一项就无法做台次 ↔ 批次关联。 */
export const REQUIRED_COLUMNS: LedgerColumn[] = [
  'lot_no',
  'sterilizer_id',
  'sterilize_date',
  'issued_or_no',
];

/** 合并单元格向下填充的列（批次级描述列；台次与领用时间不填）。 */
export const FORWARD_FILL_COLUMNS: LedgerColumn[] = [
  'lot_no',
  'sterilizer_id',
  'sterilize_date',
  'sterilizer_operator',
  'pack_name',
  'pack_spec',
];

export const ERROR_HEADER_NOT_FOUND = 'HEADER_NOT_FOUND';
export const ERROR_COLUMN_MISSING = 'COLUMN_MISSING';
export const ERROR_ROW_TRUNCATED = 'ROW_TRUNCATED';
export const ERROR_FIELD_MISSING = 'FIELD_MISSING';
export const ERROR_ROW_OVERFLOW = 'ROW_OVERFLOW';

export type LedgerIssue = {
  code: string;
  lineNo: number;
  message: string;
};

export type LedgerRow = {
  /** 原始文件行号（1 基）。 */
  lineNo: number;
  fields: Partial<Record<LedgerColumn, string>>;
  evidence: EvidenceAnchor;
};

export type LedgerParseResult = {
  file: string;
  encoding: 'utf-8' | 'gb18030';
  /** 识别到的表头行号（1 基）。 */
  headerLine: number;
  rows: LedgerRow[];
  issues: LedgerIssue[];
};

export class LedgerParseError extends Error {
  readonly code: string;
  readonly lineNo: number;

  constructor(code: string, message: string, lineNo = 0) {
    super(`${code}: ${message}`);
    this.name = 'LedgerParseError';
    this.code = code;
    this.lineNo = lineNo;
  }
}

function normalizeHeaderCell(cell: string): string {
  return toHalfWidth(cell).value.replace(/\s+/gu, '').toLowerCase();
}

const ALIAS_LOOKUP: Map<string, LedgerColumn> = (() => {
  const map = new Map<string, LedgerColumn>();
  for (const [column, aliases] of Object.entries(COLUMN_ALIASES) as [LedgerColumn, string[]][]) {
    for (const alias of aliases) {
      map.set(normalizeHeaderCell(alias), column);
    }
  }
  return map;
})();

function mapHeaderCell(cell: string): LedgerColumn | undefined {
  return ALIAS_LOOKUP.get(normalizeHeaderCell(cell));
}

/** 解析一行 CSV（支持双引号包裹与 `""` 转义）。引号未闭合视为该行被截断。 */
export function parseCsvLine(line: string): { fields: string[]; truncated: boolean } {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;
  let truncated = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i] as string;
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === ',') {
      fields.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (inQuotes) {
    truncated = true;
  }
  fields.push(current);
  return { fields, truncated };
}

/** 编码识别：先按 UTF-8 严格解码，失败再按 GB18030 解码；都不行则显式失败。 */
export function detectAndDecode(buffer: Buffer): {
  encoding: 'utf-8' | 'gb18030';
  text: string;
} {
  try {
    return decodeBuffer(buffer);
  } catch (err) {
    throw new LedgerParseError(ERROR_ENCODING, (err as Error).message.replace(/^ENCODING_ERROR:\s*/u, ''));
  }
}

function splitLines(text: string): string[] {
  return text.split(/\r\n|\n|\r/u);
}

type HeaderDetection = {
  lineNo: number;
  mapping: Map<number, LedgerColumn>;
  columnCount: number;
};

/**
 * 表头识别：Excel 导出常见「标题行 + 分组行 + 列名行」三层表头，
 * 靠「哪一行命中最多已知列别名」来定位真正的列名行。
 */
export function detectHeader(lines: string[]): HeaderDetection | undefined {
  let best: HeaderDetection | undefined;
  const scanLimit = Math.min(lines.length, 20);
  for (let i = 0; i < scanLimit; i++) {
    const line = lines[i];
    if (line === undefined || line.trim().length === 0) {
      continue;
    }
    const { fields } = parseCsvLine(line);
    const mapping = new Map<number, LedgerColumn>();
    const used = new Set<LedgerColumn>();
    for (let c = 0; c < fields.length; c++) {
      const cell = fields[c] as string;
      if (cell.trim().length === 0) {
        continue;
      }
      const column = mapHeaderCell(cell);
      if (column && !used.has(column)) {
        mapping.set(c, column);
        used.add(column);
      }
    }
    if (!best || mapping.size > best.mapping.size) {
      best = { lineNo: i + 1, mapping, columnCount: fields.length };
    }
  }
  return best;
}

/** 解析一个批次台账文件。 */
export function parseCssdLedger(filePath: string): LedgerParseResult {
  let buffer: Buffer;
  try {
    buffer = readFileSync(filePath);
  } catch (err) {
    throw new LedgerParseError(ERROR_ENCODING, `文件不可读：${(err as Error).message}`);
  }

  const { encoding, text } = detectAndDecode(buffer);
  const lines = splitLines(text);
  const issues: LedgerIssue[] = [];

  const header = detectHeader(lines);
  if (!header || header.mapping.size < REQUIRED_COLUMNS.length) {
    throw new LedgerParseError(
      ERROR_HEADER_NOT_FOUND,
      `前 20 行内未找到可识别的列名行（命中 ${header?.mapping.size ?? 0} 列）`
    );
  }

  const mappedColumns = new Set(header.mapping.values());
  const missing = REQUIRED_COLUMNS.filter((column) => !mappedColumns.has(column));
  if (missing.length > 0) {
    issues.push({
      code: ERROR_COLUMN_MISSING,
      lineNo: header.lineNo,
      message: `缺少必需列：${missing.join('、')}`,
    });
    return { file: filePath, encoding, headerLine: header.lineNo, rows: [], issues };
  }

  const rows: LedgerRow[] = [];
  const lastFilled: Partial<Record<LedgerColumn, string>> = {};

  for (let i = header.lineNo; i < lines.length; i++) {
    const rawLine = lines[i];
    if (rawLine === undefined || rawLine.trim().length === 0) {
      continue;
    }
    const lineNo = i + 1;
    const { fields, truncated } = parseCsvLine(rawLine);

    if (truncated) {
      issues.push({
        code: ERROR_ROW_TRUNCATED,
        lineNo,
        message: '该行引号未闭合，末行被截断',
      });
      continue;
    }
    if (fields.length < header.columnCount) {
      issues.push({
        code: ERROR_ROW_TRUNCATED,
        lineNo,
        message: `列数不足：表头 ${header.columnCount} 列，本行 ${fields.length} 列`,
      });
      continue;
    }
    if (fields.length > header.columnCount) {
      issues.push({
        code: ERROR_ROW_OVERFLOW,
        lineNo,
        message: `列数超出：表头 ${header.columnCount} 列，本行 ${fields.length} 列`,
      });
    }

    // 合并单元格的判定：本行自己有没有批号。
    //   - 批号为空 → 本行是 Excel 里纵向合并出来的「续行」，批次级列向下填充；
    //   - 批号非空 → 本行是一个新批次，灭菌器编号等列空着就是**真的缺**，
    //     绝不能从上一批次继承（否则会把两个批次并成一个，召回面全错）。
    let lotIndex: number | undefined;
    for (const [index, column] of header.mapping) {
      if (column === 'lot_no') {
        lotIndex = index;
        break;
      }
    }
    const rawLotCell = lotIndex === undefined ? '' : (fields[lotIndex] ?? '').trim();
    const isMergedContinuation = rawLotCell.length === 0;

    const rowFields: Partial<Record<LedgerColumn, string>> = {};
    for (const [index, column] of header.mapping) {
      const raw = fields[index] ?? '';
      const value = raw.trim();
      if (value.length > 0) {
        rowFields[column] = value;
        lastFilled[column] = value;
      } else if (isMergedContinuation && FORWARD_FILL_COLUMNS.includes(column)) {
        // 合并单元格：空单元格继承上一行的批次级取值
        const inherited = lastFilled[column];
        if (inherited !== undefined) {
          rowFields[column] = inherited;
        }
      }
    }

    if (!rowFields.lot_no) {
      issues.push({
        code: ERROR_FIELD_MISSING,
        lineNo,
        message: '批号缺失（且无法由合并单元格继承）',
      });
      continue;
    }

    rows.push({
      lineNo,
      fields: rowFields,
      evidence: makeAnchor(filePath, lineNo, rawLine),
    });
  }

  return { file: filePath, encoding, headerLine: header.lineNo, rows, issues };
}

/** 严格模式：任一行有问题整体抛出 LedgerParseError（用于 watcher 整体拒绝入库）。 */
export function parseCssdLedgerStrict(filePath: string): LedgerParseResult {
  const result = parseCssdLedger(filePath);
  if (result.issues.length > 0) {
    const first = result.issues[0] as LedgerIssue;
    throw new LedgerParseError(first.code, first.message, first.lineNo);
  }
  return result;
}

/** 值归一化前置：批号保留前导零、日期文本化统一 ISO、灭菌器编号去空白。 */
export type NormalizedLedgerRow = {
  lineNo: number;
  lotNo: string;
  sterilizerId: string;
  sterilizeDate: string;
  issuedOrNo: string;
  issuedAt: string;
  evidence: EvidenceAnchor;
  errors: string[];
};

export function normalizeLedgerRow(row: LedgerRow): NormalizedLedgerRow {
  const errors: string[] = [];
  const rawLot = row.fields.lot_no ?? '';
  const lot = normalizeLotNo(rawLot);
  if (lot.error) {
    errors.push(lot.error);
  }
  const sterilizer = normalizeSterilizerId(row.fields.sterilizer_id ?? '');
  if (sterilizer.normalized.length === 0) {
    errors.push('KEY_INCOMPLETE: 缺少 sterilizer_id');
  }
  const date = normalizeDate(row.fields.sterilize_date ?? '');
  if (date.error || !date.iso) {
    errors.push(date.error ?? 'KEY_INCOMPLETE: 缺少 sterilize_date');
  }
  return {
    lineNo: row.lineNo,
    lotNo: lot.normalized,
    sterilizerId: sterilizer.normalized,
    sterilizeDate: date.iso ?? '',
    issuedOrNo: row.fields.issued_or_no ?? '',
    issuedAt: row.fields.issued_at ?? '',
    evidence: row.evidence,
    errors,
  };
}

export const CSSD_DROP_DIR_ENV = 'CF_CSSD_DROP_DIR';

/** CSSD 文件投递适配器：实现与 HIS / LIS 相同的 SourcePort 端口。 */
export class CssdDropAdapter implements SourcePort {
  readonly id = 'cssd-drop' as const;
  private readonly dropDir: string;

  constructor(dropDir?: string) {
    this.dropDir = (dropDir ?? process.env[CSSD_DROP_DIR_ENV] ?? '').trim();
  }

  async fetch(options: SourceFetchOptions = {}): Promise<SourceFetchResult> {
    const dir = options.override ?? this.dropDir;
    const bundles: CaseTraceBundle[] = [];
    const failedRows: FailedRow[] = [];
    if (dir.length === 0) {
      failedRows.push(
        makeFailedRow('SOURCE_UNAVAILABLE', 'CF_CSSD_DROP_DIR', 'CSSD 投递目录', '未配置投递目录')
      );
      return { source: this.id, bundles, failedRows };
    }
    let names: string[];
    try {
      names = readdirSync(dir).filter((name) => /\.csv$/iu.test(name)).sort();
    } catch (err) {
      failedRows.push(
        makeFailedRow('SOURCE_UNAVAILABLE', dir, 'CSSD 投递目录', (err as Error).message)
      );
      return { source: this.id, bundles, failedRows };
    }
    const seenBatches = new Set<string>();
    for (const name of names) {
      const filePath = join(dir, name);
      try {
        const parsed = parseCssdLedger(filePath);
        for (const issue of parsed.issues) {
          failedRows.push(
            makeFailedRow(
              normalizeErrorCode(issue.code),
              `${name}:${issue.lineNo}`,
              'CSSD 批次台账',
              issue.message
            )
          );
        }
        for (const row of parsed.rows) {
          const normalized = normalizeLedgerRow(row);
          if (normalized.errors.length > 0) {
            const firstError = normalized.errors[0] ?? '';
            const code = firstError.startsWith('KEY_INCOMPLETE')
              ? 'FIELD_MISSING'
              : normalizeErrorCode(firstError.split(':')[0] ?? '');
            failedRows.push(
              makeFailedRow(code, `${name}:${normalized.lineNo}`, 'CSSD 批次台账', normalized.errors.join('; '))
            );
            continue;
          }
          const batchKey = `${normalized.lotNo}|${normalized.sterilizerId}|${normalized.sterilizeDate}`;
          if (seenBatches.has(batchKey)) {
            failedRows.push(
              makeFailedRow(
                'DUPLICATE_KEY',
                `${name}:${normalized.lineNo}`,
                'CSSD 批次台账',
                `重复批次号（三元键已存在）：${batchKey}`
              )
            );
            continue;
          }
          seenBatches.add(batchKey);
          const bundle = emptyBundle();
          // 先铺扩展列，再写归一化后的核心列，避免原始写法覆盖归一化结果。
          for (const [column, value] of Object.entries(row.fields)) {
            if (column in bundle && value !== undefined) {
              (bundle as unknown as Record<string, string>)[column] = value;
            }
          }
          bundle.lot_no = normalized.lotNo;
          bundle.sterilizer_id = normalized.sterilizerId;
          bundle.sterilize_date = normalized.sterilizeDate;
          bundle.issued_or_no = normalized.issuedOrNo;
          bundle.issued_at = normalized.issuedAt;
          bundle.or_no = normalized.issuedOrNo;
          bundle.evidence = [normalized.evidence];
          bundles.push(bundle);
        }
      } catch (err) {
        const code = err instanceof LedgerParseError ? err.code : 'ENCODING_ERROR';
        failedRows.push(
          makeFailedRow(normalizeErrorCode(code), name, 'CSSD 批次台账', (err as Error).message)
        );
      }
    }
    return { source: this.id, bundles, failedRows };
  }
}
