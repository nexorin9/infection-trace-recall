/**
 * 任务 9：错误码 → severity 映射与失败行必填字段断言。
 */

import { describe, expect, it } from 'vitest';

import { makeLogRecord, StructuredLogger } from '../../src/ops/logger.js';
import {
  ERROR_SEVERITY,
  isSourceErrorCode,
  makeFailedRow,
  normalizeErrorCode,
  SOURCE_ERROR_CODES,
  SourceError,
} from '../../src/sources/errors.js';

describe('统一错误码体系', () => {
  it('八个核心错误码齐备且映射完整', () => {
    const core = [
      'SOURCE_UNAVAILABLE',
      'FIELD_RENAMED',
      'ENCODING_ERROR',
      'PERMISSION_DENIED',
      'ROW_TRUNCATED',
      'DUPLICATE_KEY',
      'TIMEOUT',
      'FIELD_MISSING',
    ];
    for (const code of core) {
      expect(SOURCE_ERROR_CODES).toContain(code);
      expect(ERROR_SEVERITY[code as keyof typeof ERROR_SEVERITY]).toBeDefined();
    }
    for (const code of SOURCE_ERROR_CODES) {
      expect(['error', 'warning', 'info']).toContain(ERROR_SEVERITY[code]);
    }
  });

  it('失败行必填字段齐全，未知码显式归一而非静默放过', () => {
    for (const code of SOURCE_ERROR_CODES) {
      const row = makeFailedRow(code, 'r1', '节点', '说明');
      expect(row.id).toBe('r1');
      expect(row.name).toBe('节点');
      expect(row.severity).toBe(ERROR_SEVERITY[code]);
      expect(row.code).toBe(code);
      expect(row.details).toBe('说明');
    }
    expect(normalizeErrorCode('INVALID_LOT_NO')).toBe('INVALID_LOT_NO');
    expect(isSourceErrorCode('RANDOM_CODE')).toBe(false);
    expect(normalizeErrorCode('RANDOM_CODE')).toBe('BUSINESS_ERROR');
  });

  it('SourceError 可转为带码失败行并写入结构化日志', () => {
    const err = new SourceError('TIMEOUT', '超过 3000ms');
    const row = err.toFailedRow('lis-1', 'LIS 微生物接口');
    expect(row.code).toBe('TIMEOUT');
    expect(row.severity).toBe('error');

    const lines: string[] = [];
    const logger = new StructuredLogger((line) => lines.push(line));
    const record = logger.error({
      run_id: '<RUN-1>',
      node: 'lis-http',
      code: row.code,
      duration_ms: 3000,
      message: 'API timeout',
    });
    expect(record.run_id).toBe('<RUN-1>');
    expect(record.node).toBe('lis-http');
    expect(record.code).toBe('TIMEOUT');
    expect(record.duration_ms).toBe(3000);
    expect(JSON.parse(lines[0] as string)).toEqual(record);
    expect(() => makeLogRecord({ node: 'x', code: 'UNKNOWN', message: 'm' })).toThrow(
      'UNKNOWN_ERROR_CODE'
    );
  });
});
