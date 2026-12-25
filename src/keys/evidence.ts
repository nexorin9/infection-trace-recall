/**
 * 行级证据锚点：每条结论都要能点回原始记录的那一行。
 *
 * 没有锚点，卡片上的「这批用于 OR20240305001」就只是草稿——消毒供应室护士长无法核对，
 * 就不敢点确认，后面整条召回链路都会停在人工口头确认这一步。
 */

import { readFileSync } from 'node:fs';

import { decodeBuffer } from '../util/encoding.js';

export type EvidenceAnchor = {
  /** 来源文件路径（相对或绝对均可，取决于调用方）。 */
  sourceFile: string;
  /** 原始文件行号，1 基。 */
  lineNo: number;
  /** 原文行（逐字保存，不做任何加工）。 */
  rawLine: string;
};

export function makeAnchor(sourceFile: string, lineNo: number, rawLine: string): EvidenceAnchor {
  return { sourceFile, lineNo, rawLine };
}

/** 读取指定文件指定行（1 基）。文件不可读或行号越界时返回 undefined。 */
export function readLineAt(filePath: string, lineNo: number): string | undefined {
  if (lineNo < 1) {
    return undefined;
  }
  let content: string;
  try {
    // 台账可能是 GB18030，回放时按同样的识别规则解码，否则生僻字回放出来是乱码。
    content = decodeBuffer(readFileSync(filePath)).text;
  } catch {
    return undefined;
  }
  const lines = content.split(/\r\n|\n|\r/u);
  const line = lines[lineNo - 1];
  return line === undefined ? undefined : line;
}

export type AnchorReplay = {
  ok: boolean;
  rawLine?: string;
  error?: string;
};

/**
 * 按锚点回放原文行：读文件第 `lineNo` 行，与锚点里存的原文逐字比较。
 * 逐字相等才算回放成功——这正是「每条结论都能点回原文」的验收口径。
 */
export function replayAnchor(anchor: EvidenceAnchor): AnchorReplay {
  const rawLine = readLineAt(anchor.sourceFile, anchor.lineNo);
  if (rawLine === undefined) {
    return { ok: false, error: `ANCHOR_NOT_FOUND: ${anchor.sourceFile}:${anchor.lineNo}` };
  }
  if (rawLine !== anchor.rawLine) {
    return { ok: false, rawLine, error: 'ANCHOR_MISMATCH: 原文行与锚点记录不一致' };
  }
  return { ok: true, rawLine };
}

/** 三类来源的锚点定位方式。 */
export type EvidenceSourceKind = 'cssd_file' | 'his_view' | 'lis_api';

export type TypedEvidenceAnchor =
  | ({ kind: 'cssd_file'; sourceFile: string; lineNo: number; rawLine: string })
  | ({ kind: 'his_view'; sourceFile: string; lineNo: 0; recordKey: string; field: string; rawLine: string })
  | ({ kind: 'lis_api'; sourceFile: string; lineNo: 0; recordKey: string; jsonPath: string; rawLine: string });

/** CSSD 台账文件：文件路径 + 行号。 */
export function makeFileAnchor(sourceFile: string, lineNo: number, rawLine: string): TypedEvidenceAnchor {
  return { kind: 'cssd_file', sourceFile, lineNo, rawLine };
}

/** HIS 视图：视图名 + 主键 + 字段名（非文件来源，lineNo 固定 0）。 */
export function makeHisAnchor(
  viewName: string,
  recordKey: string,
  field: string,
  rawLine: string
): TypedEvidenceAnchor {
  return { kind: 'his_view', sourceFile: viewName, lineNo: 0, recordKey, field, rawLine };
}

/** LIS 接口：标本号 + 响应 JSON 路径（非文件来源，lineNo 固定 0）。 */
export function makeLisAnchor(
  endpoint: string,
  specimenNo: string,
  jsonPath: string,
  rawLine: string
): TypedEvidenceAnchor {
  return { kind: 'lis_api', sourceFile: endpoint, lineNo: 0, recordKey: specimenNo, jsonPath, rawLine };
}

/** 记录取回端口：按来源 + 主键取一条原始记录（HIS 视图行或 LIS 响应体）。 */
export type RecordLookup = (source: string, recordKey: string) => string | Record<string, unknown> | undefined;

/** 按 JSON 路径取原始值（仅支持 `$.a.b` / `$.a[0].b` 形态）。 */
export function extractByJsonPath(payload: unknown, jsonPath: string): string | undefined {
  const tokens = jsonPath
    .replace(/^\$\.?/u, '')
    .split('.')
    .filter((token) => token.length > 0);
  let current: unknown = payload;
  for (const token of tokens) {
    const arrayMatch = /^([^[]+)\[([0-9]+)\]$/u.exec(token);
    const key = arrayMatch ? (arrayMatch[1] as string) : token;
    if (current === null || typeof current !== 'object') {
      return undefined;
    }
    current = (current as Record<string, unknown>)[key];
    if (arrayMatch) {
      if (!Array.isArray(current)) {
        return undefined;
      }
      current = current[Number(arrayMatch[2])];
    }
  }
  if (current === undefined || current === null) {
    return undefined;
  }
  return typeof current === 'string' ? current : JSON.stringify(current);
}

/**
 * 三类锚点的统一回放 API：给定锚点返回原文行 / 记录值，逐字比较才算成功。
 *
 * CSSD 文件走 `readLineAt`；HIS 视图与 LIS 接口走调用方注入的 `lookup`（真实取数端口），
 * 不把院内库连接硬编码进证据层。
 */
export function replayTypedAnchor(anchor: TypedEvidenceAnchor, lookup?: RecordLookup): AnchorReplay {
  if (anchor.kind === 'cssd_file') {
    return replayAnchor({
      sourceFile: anchor.sourceFile,
      lineNo: anchor.lineNo,
      rawLine: anchor.rawLine,
    });
  }
  if (!lookup) {
    return {
      ok: false,
      error: `ANCHOR_LOOKUP_MISSING: ${anchor.kind} 需要注入记录取回端口`,
    };
  }
  const record = lookup(anchor.sourceFile, anchor.recordKey);
  if (record === undefined) {
    return {
      ok: false,
      error: `ANCHOR_NOT_FOUND: ${anchor.sourceFile}#${anchor.recordKey}`,
    };
  }
  let value: string | undefined;
  if (anchor.kind === 'his_view') {
    value =
      typeof record === 'string'
        ? record
        : extractByJsonPath(record, `$.${anchor.field}`) ?? JSON.stringify(record[anchor.field]);
  } else {
    value =
      typeof record === 'string'
        ? extractByJsonPath(JSON.parse(record) as unknown, anchor.jsonPath)
        : extractByJsonPath(record, anchor.jsonPath);
  }
  if (value === undefined) {
    const locator = anchor.kind === 'his_view' ? anchor.field : anchor.jsonPath;
    return {
      ok: false,
      error: `ANCHOR_FIELD_NOT_FOUND: ${anchor.sourceFile}#${anchor.recordKey} ${locator}`,
    };
  }
  if (value !== anchor.rawLine) {
    return { ok: false, rawLine: value, error: 'ANCHOR_MISMATCH: 原文值与锚点记录不一致' };
  }
  return { ok: true, rawLine: value };
}
