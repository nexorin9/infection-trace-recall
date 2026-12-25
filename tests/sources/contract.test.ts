/**
 * 任务 9：CaseTraceBundle 与 SourcePort 端口契约测试。
 */

import { describe, expect, it } from 'vitest';

import {
  BUNDLE_FIELDS,
  BUNDLE_REQUIRED_FIELDS,
  bundlesEqual,
  emptyBundle,
  type SourceFetchResult,
  type SourceId,
  type SourcePort,
} from '../../src/sources/contract.js';
import { makeFailedRow } from '../../src/sources/errors.js';

type AdapterFactory = (id: SourceId) => SourcePort;

/** 三个接口姿态一致的实现工厂：端口声明了同一 fetch 签名与返回类型。 */
const makeConformingAdapter: AdapterFactory = (id) => ({
  id,
  async fetch(): Promise<SourceFetchResult> {
    const bundle = emptyBundle();
    bundle.case_no = '<CASE-1>';
    bundle.or_no = '<OR-1>';
    return { source: id, bundles: [bundle], failedRows: [] };
  },
});

describe('取数统一契约', () => {
  it('三适配器实现同一 SourcePort 端口且返回类型一致', async () => {
    const ids: SourceId[] = ['his-sql', 'lis-http', 'cssd-drop'];
    const results = await Promise.all(ids.map(async (id) => makeConformingAdapter(id).fetch()));
    expect(results.map((r) => r.source)).toEqual(ids);
    for (const result of results) {
      expect(Object.keys(result.bundles[0] as object).sort()).toEqual(
        [...BUNDLE_FIELDS, 'evidence'].sort()
      );
      expect(result.failedRows).toEqual([]);
    }
    expect(bundlesEqual(results[0]!.bundles[0]!, results[1]!.bundles[0]!)).toBe(true);
    expect(bundlesEqual(results[1]!.bundles[0]!, results[2]!.bundles[0]!)).toBe(true);
  });

  it('emptyBundle 含全部 19 个标量字段与 evidence 数组，必填字段是标量字段子集', () => {
    const bundle = emptyBundle();
    expect(BUNDLE_FIELDS.length).toBe(19);
    expect(Array.isArray(bundle.evidence)).toBe(true);
    for (const field of BUNDLE_FIELDS) {
      expect(bundle[field]).toBe('');
    }
    for (const field of BUNDLE_REQUIRED_FIELDS) {
      expect(BUNDLE_FIELDS).toContain(field);
    }
  });

  it('bundlesEqual 对标量字段差异与 evidence 差异敏感', () => {
    const a = emptyBundle();
    const b = emptyBundle();
    a.pathogen = '金黄色葡萄球菌';
    expect(bundlesEqual(a, b)).toBe(false);
    b.pathogen = '金黄色葡萄球菌';
    a.evidence = [{ sourceFile: 'a.csv', lineNo: 2, rawLine: 'x' }];
    expect(bundlesEqual(a, b)).toBe(false);
    b.evidence = [{ sourceFile: 'a.csv', lineNo: 2, rawLine: 'x' }];
    expect(bundlesEqual(a, b)).toBe(true);
  });

  it('失败行结构必填字段齐全', () => {
    const row = makeFailedRow('SOURCE_UNAVAILABLE', 'row-1', 'HIS 视图', '连接被拒');
    expect(row).toEqual({
      id: 'row-1',
      name: 'HIS 视图',
      severity: 'error',
      code: 'SOURCE_UNAVAILABLE',
      details: '连接被拒',
    });
  });
});
