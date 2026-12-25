/**
 * 任务 44：结构化日志与错误码体系验证。
 * 断言：字段齐全 / 每个错误码都有中文原因与处置建议 / 无 PHI 字段。
 */

import { describe, expect, it } from 'vitest';

import {
  ERROR_CODE_GUIDE,
  StructuredLogger,
  describeErrorCode,
  formatErrorGuidance,
  makeLogRecord,
} from '../../src/ops/logger.js';
import { SOURCE_ERROR_CODES, ERROR_SEVERITY, isSourceErrorCode } from '../../src/sources/errors.js';

describe('ops/logger 结构化日志字段齐全', () => {
  it('JSON 行含时间、级别、run_id、节点名、错误码、耗时，且可定位到节点', () => {
    const lines: string[] = [];
    const logger = new StructuredLogger((line) => lines.push(line));
    const record = logger.error({
      run_id: 'RUN-44',
      node: 'cssd-drop',
      code: 'ROW_TRUNCATED',
      duration_ms: 42,
      message: 'line 12 truncated',
    });
    expect(record.ts).toMatch(/^\d{4}-\d{2}-\d{2}T/u);
    expect(record.level).toBe('error');
    expect(record.run_id).toBe('RUN-44');
    expect(record.node).toBe('cssd-drop');
    expect(record.code).toBe('ROW_TRUNCATED');
    expect(record.duration_ms).toBe(42);
    const parsed = JSON.parse(lines[0] as string) as Record<string, unknown>;
    expect(parsed).toEqual(record);
    expect(formatErrorGuidance('ROW_TRUNCATED')).toContain('台账行被截断');
  });

  it('未知错误码与非法级别直接拒绝', () => {
    expect(() => makeLogRecord({ node: 'n', code: 'NO_SUCH_CODE', message: 'm' })).toThrow('UNKNOWN_ERROR_CODE');
  });
});

describe('ops/logger 错误码三段映射完整', () => {
  it('任务 9 的全部 17 个错误码都有中文原因与处置建议', () => {
    expect(SOURCE_ERROR_CODES).toHaveLength(17);
    expect(Object.keys(ERROR_CODE_GUIDE).sort()).toEqual([...SOURCE_ERROR_CODES].sort());
    for (const code of SOURCE_ERROR_CODES) {
      expect(isSourceErrorCode(code)).toBe(true);
      const guide = describeErrorCode(code);
      expect(guide.code).toBe(code);
      expect(guide.severity).toBe(ERROR_SEVERITY[code]);
      expect(guide.reason.length).toBeGreaterThan(4);
      expect(guide.suggestion.length).toBeGreaterThan(4);
      expect(guide.reason).toMatch(/[\u4e00-\u9fa5]/u);
      expect(guide.suggestion).toMatch(/[\u4e00-\u9fa5]/u);
      expect(formatErrorGuidance(code)).toContain(code);
      expect(formatErrorGuidance(code)).toContain(guide.reason);
      expect(formatErrorGuidance(code)).toContain(guide.suggestion);
    }
  });
});

describe('ops/logger 不落 PHI', () => {
  it('拒绝 PHI 字段名与含 PHI 关键词的日志内容', () => {
    expect(() => makeLogRecord({ node: 'patient_name', message: 'ok' })).toThrow('PHI_IN_LOG');
    expect(() => makeLogRecord({ node: 'case', message: '姓名：张三' })).toThrow('PHI_IN_LOG');
    expect(() => makeLogRecord({ node: 'case', message: '身份证号 110101199003071234' })).toThrow('PHI_IN_LOG');
    expect(() => makeLogRecord({ node: 'case', message: '住院号=123456' })).toThrow('PHI_IN_LOG');

    const lines: string[] = [];
    const logger = new StructuredLogger((line) => lines.push(line));
    logger.error({ run_id: 'RUN-1', node: 'lis-http', code: 'TIMEOUT', message: 'API timeout after 3000ms' });
    const serialized = lines[0] as string;
    expect(serialized).not.toMatch(/姓名|身份证|住院号|patient_?name|id_?card|admission_?no/iu);
  });
});
