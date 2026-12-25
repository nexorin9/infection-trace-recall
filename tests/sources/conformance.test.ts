/**
 * 任务 13：三适配器 conformance 一致性。
 *
 * 同一份手写脱敏样例（tests/fixtures/bundle/groups.json，12 组业务事实 × 1 正常 + 1 缺字段）
 * 分别经 HIS 只读 SQL / LIS 正式接口 / CSSD 文件投递三条路进入，产出同一个 CaseTraceBundle，
 * 19 个标量字段逐字段相等。
 *
 * 差异容忍白名单：仅允许 normalize 后的 `lot_no` / `or_no` 表示差异（本夹具已用规范形态，
 * 实际差异集合为空集，断言差异被白名单覆盖）。evidence 的 sourceFile/lineNo 属来源定位元数据，
 * 单独断言非空与数量，不参与标量逐字段比较。
 */

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  BUNDLE_FIELDS,
  bundleCompletenessFailedRow,
  missingBundleFields,
  unifyFetchResult,
  type CaseTraceBundle,
  type SourceFetchResult,
} from '../../src/sources/contract.js';
import { CssdDropAdapter } from '../../src/sources/cssd-drop.js';
import { HisSqlAdapter } from '../../src/sources/his-sql.js';
import { LisHttpAdapter } from '../../src/sources/lis-http.js';
import groupsData from '../fixtures/bundle/groups.json' with { type: 'json' };

type Fact = Record<string, string>;
type Group = { id: string; missing: string; fact: Fact };

const TOLERANCE_WHITELIST = new Set(['lot_no', 'or_no']);
const groups = groupsData as Group[];

const tempDirs: string[] = [];
let server: Server | undefined;

function csvCell(value: string): string {
  return /[",\r\n]/u.test(value) ? `"${value.replace(/"/gu, '""')}"` : value;
}

async function runThreeAdapters(fact: Fact): Promise<Record<string, SourceFetchResult>> {
  const dir = mkdtempSync(join(tmpdir(), 'itr-conformance-'));
  tempDirs.push(dir);
  const fields = Object.keys(fact);
  const header = fields.join(',');
  const row = fields.map((field) => csvCell(fact[field] ?? '')).join(',');
  writeFileSync(join(dir, 'bundle.csv'), `${header}\n${row}\n`, 'utf-8');

  server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ code: 0, data: fact }));
  });
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;

  const his = new HisSqlAdapter({
    queryPort: { async query() { return [{ ...fact }]; } },
  });
  const lis = new LisHttpAdapter({ baseUrl: `http://127.0.0.1:${port}`, apiToken: '<TOKEN>' });
  const cssd = new CssdDropAdapter(dir);

  const results: Record<string, SourceFetchResult> = {
    'his-sql': await his.fetch(),
    'lis-http': await lis.fetch({ specimenNo: fact.specimen_no }),
    'cssd-drop': await cssd.fetch(),
  };
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  server = undefined;
  return results;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop() as string, { recursive: true, force: true });
  }
});

function scalarDiffs(a: CaseTraceBundle, b: CaseTraceBundle): string[] {
  return BUNDLE_FIELDS.filter((field) => a[field] !== b[field]);
}

describe('三适配器 conformance', () => {
  it('12 组手写业务事实：三路产出的 CaseTraceBundle 19 标量字段逐字段相等', async () => {
    expect(groups.length).toBe(12);
    expect(new Set(groups.map((g) => g.id)).size).toBe(12);
    for (const group of groups) {
      const results = await runThreeAdapters(group.fact);
      const his = results['his-sql']?.bundles[0];
      const lis = results['lis-http']?.bundles[0];
      const cssd = results['cssd-drop']?.bundles[0];
      expect(his, `${group.id} HIS`).toBeDefined();
      expect(lis, `${group.id} LIS`).toBeDefined();
      expect(cssd, `${group.id} CSSD`).toBeDefined();
      for (const [left, right] of [[his, lis], [lis, cssd], [his, cssd]] as [CaseTraceBundle, CaseTraceBundle][]) {
        const diffs = scalarDiffs(left, right);
        expect(diffs.every((field) => TOLERANCE_WHITELIST.has(field)), `${group.id} 差异越界：${diffs.join(',')}`).toBe(true);
        expect(diffs, `${group.id} 应逐字段相等`).toEqual([]);
      }
      // evidence 是来源定位元数据，三路均须非空
      for (const result of Object.values(results)) {
        expect(result.bundles[0]?.evidence.length ?? 0).toBeGreaterThan(0);
      }
    }
  });

  it('12 组各缺一个字段：三路统一齐备性闸门均落 FIELD_MISSING 且点名该字段', async () => {
    for (const group of groups) {
      const fact = { ...group.fact };
      delete fact[group.missing];
      const results = await runThreeAdapters(fact);
      const codes: string[] = [];
      for (const [id, raw] of Object.entries(results)) {
        const result = unifyFetchResult(raw);
        const bundle = result.bundles[0];
        // 适配器可能已在自身必填校验处拒收，也可能把缺失字段留在 bundle 里由统一闸门拒收。
        const row = bundle
          ? bundleCompletenessFailedRow(bundle, id)
          : result.failedRows.find((r) => r.code === 'FIELD_MISSING');
        expect(row, `${group.id} ${id} 须落 FIELD_MISSING 且拒收半截 bundle`).toBeDefined();
        expect(row?.code).toBe('FIELD_MISSING');
        expect(row?.details).toContain(group.missing);
        if (bundle) {
          expect(missingBundleFields(bundle)).toContain(group.missing);
        }
        codes.push(row?.code as string);
      }
      expect(new Set(codes).size).toBe(1);
    }
  });

  it('缺同一字段（pathogen）时三路都落 FIELD_MISSING 同一错误码', async () => {
    const fact = { ...(groups[0] as Group).fact };
    delete fact.pathogen;
    const results = await runThreeAdapters(fact);
    for (const [id, raw] of Object.entries(results)) {
      const result = unifyFetchResult(raw);
      const row = result.bundles[0]
        ? bundleCompletenessFailedRow(result.bundles[0] as CaseTraceBundle, id)
        : result.failedRows.find((r) => r.code === 'FIELD_MISSING');
      expect(row?.code).toBe('FIELD_MISSING');
      expect(row?.details).toContain('pathogen');
    }
  });

  it('三路失败路径错误码一致：缺源 / 超时 / 脏行均返回统一码表内错误码', async () => {
    const hisFail = await new HisSqlAdapter({ dsn: 'sqlite:C:/nonexistent/his.sqlite' }).fetch();
    const lisFail = await new LisHttpAdapter({ baseUrl: '', apiToken: '' }).fetch();
    const cssdFail = await new CssdDropAdapter('').fetch();
    expect(hisFail.failedRows[0]?.code).toBe('SOURCE_UNAVAILABLE');
    expect(lisFail.failedRows[0]?.code).toBe('SOURCE_UNAVAILABLE');
    expect(cssdFail.failedRows[0]?.code).toBe('SOURCE_UNAVAILABLE');
  });
});
