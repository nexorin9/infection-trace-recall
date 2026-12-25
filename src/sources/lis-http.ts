/**
 * 取数形态②：LIS 微生物正式接口适配器。
 *
 * 正式协议：`GET {CF_LIS_BASE_URL}/api/v1/microbiology/{specimen_no}`
 * Bearer 取自 `CF_LIS_API_TOKEN`，超时取自 `CF_LIS_TIMEOUT_MS`（默认 3000ms）。
 * 标本号 ≠ 台次号，需经 `src/sources/binding.ts` 做病例号二次绑定。
 *
 * 失败路径（各有显式错误码，不填默认值）：
 * - 404 → NOT_FOUND
 * - 业务错误码 → BUSINESS_ERROR
 * - 超时 → TIMEOUT
 * - 部分成功（多病原体结果只返回部分）→ PARTIAL_SUCCESS 失败行 + 已成功条目
 * - 缺字段 → FIELD_MISSING
 * - 重复拉取幂等（同 specimen_no 去重，不产生重复批次）
 */

import { makeLisAnchor } from '../keys/evidence.js';
import {
  BUNDLE_FIELDS,
  emptyBundle,
  type CaseTraceBundle,
  type SourceFetchOptions,
  type SourceFetchResult,
  type SourcePort,
} from './contract.js';
import { makeFailedRow, type FailedRow } from './errors.js';

export const LIS_BASE_URL_ENV = 'CF_LIS_BASE_URL';
export const LIS_API_TOKEN_ENV = 'CF_LIS_API_TOKEN';
export const LIS_TIMEOUT_ENV = 'CF_LIS_TIMEOUT_MS';
export const LIS_ENDPOINT_TEMPLATE = '/api/v1/microbiology/{specimen_no}';
export const LIS_REQUIRED_FIELDS = ['specimen_no', 'pathogen', 'send_date'] as const;

export type LisAdapterOptions = {
  baseUrl?: string;
  apiToken?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
};

export type LisResponse = {
  code: number | string;
  message?: string;
  data?: Record<string, unknown> & {
    results?: Record<string, unknown>[];
    partial?: boolean;
  };
};

export class LisHttpAdapter implements SourcePort {
  readonly id = 'lis-http' as const;
  private readonly baseUrl: string;
  private readonly apiToken: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly seenSpecimens = new Set<string>();

  constructor(options: LisAdapterOptions = {}) {
    this.baseUrl = (options.baseUrl ?? process.env[LIS_BASE_URL_ENV] ?? '').replace(/\/+$/u, '');
    this.apiToken = options.apiToken ?? process.env[LIS_API_TOKEN_ENV] ?? '';
    const rawTimeout = options.timeoutMs ?? Number(process.env[LIS_TIMEOUT_ENV] ?? '3000');
    this.timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : 3000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  endpointFor(specimenNo: string): string {
    return `${this.baseUrl}${LIS_ENDPOINT_TEMPLATE.replace('{specimen_no}', encodeURIComponent(specimenNo))}`;
  }

  /** 把单条 LIS 结果映射为 CaseTraceBundle；缺必填字段返回 FIELD_MISSING 失败行。 */
  mapItem(
    item: Record<string, unknown>,
    specimenNo: string
  ): { bundle?: CaseTraceBundle; failedRow?: FailedRow } {
    const id = String(item.specimen_no ?? specimenNo);
    const missing = LIS_REQUIRED_FIELDS.filter((field) => {
      const value = item[field];
      return value === undefined || value === null || String(value).trim().length === 0;
    });
    if (missing.length > 0) {
      return {
        failedRow: makeFailedRow(
          'FIELD_MISSING',
          id,
          'LIS 微生物接口',
          `缺必填字段：${missing.join('、')}（不填默认值）`
        ),
      };
    }
    const bundle = emptyBundle();
    for (const field of BUNDLE_FIELDS) {
      const value = item[field];
      if (value !== undefined && value !== null) {
        (bundle as unknown as Record<string, string>)[field] = String(value);
      }
    }
    bundle.specimen_no = String(item.specimen_no ?? specimenNo);
    bundle.pathogen = String(item.pathogen);
    bundle.send_date = String(item.send_date);
    bundle.evidence = [
      makeLisAnchor(LIS_ENDPOINT_TEMPLATE, bundle.specimen_no, '$.data.pathogen', bundle.pathogen),
      makeLisAnchor(LIS_ENDPOINT_TEMPLATE, bundle.specimen_no, '$.data.send_date', bundle.send_date),
    ];
    return { bundle };
  }

  /** 批量按标本号拉取：同 specimen_no 去重，保证重复拉取幂等。 */
  async fetchSpecimens(specimenNos: string[]): Promise<SourceFetchResult> {
    const bundles: CaseTraceBundle[] = [];
    const failedRows: FailedRow[] = [];
    if (this.baseUrl.length === 0) {
      failedRows.push(
        makeFailedRow('SOURCE_UNAVAILABLE', 'LIS', 'LIS 微生物接口', `未配置 ${LIS_BASE_URL_ENV}`)
      );
      return { source: this.id, bundles, failedRows };
    }
    const unique = [...new Set(specimenNos.filter((s) => s.trim().length > 0))];
    for (const specimenNo of unique) {
      if (this.seenSpecimens.has(specimenNo)) {
        // 同标本号已取过，跳过以免产生重复批次；痕迹仍可由调用方审计。
        continue;
      }
      const result = await this.fetchOne(specimenNo);
      bundles.push(...result.bundles);
      failedRows.push(...result.failedRows);
      if (result.bundles.length > 0) {
        this.seenSpecimens.add(specimenNo);
      }
    }
    return { source: this.id, bundles, failedRows };
  }

  private async fetchOne(specimenNo: string): Promise<SourceFetchResult> {
    const empty: SourceFetchResult = { source: this.id, bundles: [], failedRows: [] };
    const endpoint = this.endpointFor(specimenNo);
    let response: Response;
    try {
      response = await this.fetchImpl(endpoint, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${this.apiToken}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const message = (err as Error).message ?? '';
      const code = /timeout|abort|timedout/iu.test(message) ? 'TIMEOUT' : 'SOURCE_UNAVAILABLE';
      empty.failedRows.push(makeFailedRow(code, specimenNo, 'LIS 微生物接口', message));
      return empty;
    }
    if (response.status === 404) {
      empty.failedRows.push(
        makeFailedRow('NOT_FOUND', specimenNo, 'LIS 微生物接口', '标本不存在（HTTP 404）')
      );
      return empty;
    }
    if (!response.ok) {
      empty.failedRows.push(
        makeFailedRow(
          response.status >= 500 ? 'SOURCE_UNAVAILABLE' : 'BUSINESS_ERROR',
          specimenNo,
          'LIS 微生物接口',
          `HTTP ${response.status}`
        )
      );
      return empty;
    }
    let payload: LisResponse;
    try {
      payload = (await response.json()) as LisResponse;
    } catch (err) {
      empty.failedRows.push(
        makeFailedRow('BUSINESS_ERROR', specimenNo, 'LIS 微生物接口', `响应非 JSON：${(err as Error).message}`)
      );
      return empty;
    }
    if (Number(payload.code) !== 0) {
      empty.failedRows.push(
        makeFailedRow(
          'BUSINESS_ERROR',
          specimenNo,
          'LIS 微生物接口',
          `业务错误码 ${String(payload.code)}：${payload.message ?? ''}`
        )
      );
      return empty;
    }
    const data = payload.data ?? {};
    const items: Record<string, unknown>[] = Array.isArray(data.results)
      ? data.results
      : [data as Record<string, unknown>];
    if (items.length === 0) {
      empty.failedRows.push(
        makeFailedRow('PARTIAL_SUCCESS', specimenNo, 'LIS 微生物接口', '返回结果集为空')
      );
      return empty;
    }
    for (const item of items) {
      const mapped = this.mapItem(item, specimenNo);
      if (mapped.bundle) {
        empty.bundles.push(mapped.bundle);
      }
      if (mapped.failedRow) {
        empty.failedRows.push(mapped.failedRow);
      }
    }
    if (data.partial === true || empty.failedRows.length > 0) {
      empty.failedRows.push(
        makeFailedRow(
          'PARTIAL_SUCCESS',
          specimenNo,
          'LIS 微生物接口',
          `多病原体结果只返回部分（${empty.bundles.length}/${items.length}），缺口已逐条列出`
        )
      );
    }
    return empty;
  }

  async fetch(options: SourceFetchOptions = {}): Promise<SourceFetchResult> {
    return this.fetchSpecimens(options.specimenNo ? [options.specimenNo] : []);
  }
}
