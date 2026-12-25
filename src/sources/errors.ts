/**
 * 统一错误码体系与失败行结构。
 *
 * 取数失败必须显式带码，不允许静默吞：信息科要能靠错误码定位「卡在哪一步、为什么取不到」，
 * 卡片错态与 CLI 也共用同一份码，避免三处说法不一。
 */

import type { EvidenceAnchor } from '../keys/evidence.js';

export const SOURCE_ERROR_CODES = [
  'SOURCE_UNAVAILABLE',
  'FIELD_RENAMED',
  'ENCODING_ERROR',
  'PERMISSION_DENIED',
  'ROW_TRUNCATED',
  'DUPLICATE_KEY',
  'TIMEOUT',
  'FIELD_MISSING',
  'KEY_INCOMPLETE',
  'INVALID_LOT_NO',
  'HEADER_NOT_FOUND',
  'COLUMN_MISSING',
  'BINDING_AMBIGUOUS',
  'NOT_FOUND',
  'BUSINESS_ERROR',
  'PARTIAL_SUCCESS',
  'OR_NO_ALIGN_CONFLICT',
] as const;

export type SourceErrorCode = (typeof SOURCE_ERROR_CODES)[number];
export type FailureSeverity = 'error' | 'warning' | 'info';

/** 错误码 → 严重级别。卡片错态与运维日志共用。 */
export const ERROR_SEVERITY: Record<SourceErrorCode, FailureSeverity> = {
  SOURCE_UNAVAILABLE: 'error',
  FIELD_RENAMED: 'error',
  ENCODING_ERROR: 'error',
  PERMISSION_DENIED: 'error',
  ROW_TRUNCATED: 'error',
  DUPLICATE_KEY: 'warning',
  TIMEOUT: 'error',
  FIELD_MISSING: 'error',
  KEY_INCOMPLETE: 'error',
  INVALID_LOT_NO: 'error',
  HEADER_NOT_FOUND: 'error',
  COLUMN_MISSING: 'error',
  BINDING_AMBIGUOUS: 'warning',
  NOT_FOUND: 'warning',
  BUSINESS_ERROR: 'error',
  PARTIAL_SUCCESS: 'warning',
  OR_NO_ALIGN_CONFLICT: 'warning',
};

export type FailedRow = {
  id: string;
  name: string;
  severity: FailureSeverity;
  code: SourceErrorCode;
  details: string;
};

/** 构造失败行：必填字段齐全，code 必须来自统一错误码表。 */
export function makeFailedRow(
  code: SourceErrorCode,
  id: string,
  name: string,
  details: string
): FailedRow {
  return { id, name, severity: ERROR_SEVERITY[code], code, details };
}

export function isSourceErrorCode(code: string): code is SourceErrorCode {
  return (SOURCE_ERROR_CODES as readonly string[]).includes(code);
}

/** 带错误码的取数异常：适配层抛错时保留码与失败行，不退化成裸 Error。 */
export class SourceError extends Error {
  readonly code: SourceErrorCode;
  readonly details: string;

  constructor(code: SourceErrorCode, details: string) {
    super(`${code}: ${details}`);
    this.name = 'SourceError';
    this.code = code;
    this.details = details;
  }

  toFailedRow(id: string, name: string): FailedRow {
    return makeFailedRow(this.code, id, name, this.details);
  }
}

/** 归一化不同来源的错误码别名（如解析器的 INVALID_LOT_NO）到统一码表。 */
export function normalizeErrorCode(code: string): SourceErrorCode {
  if (isSourceErrorCode(code)) {
    return code;
  }
  return 'BUSINESS_ERROR';
}

export type AnchorInput = EvidenceAnchor;
