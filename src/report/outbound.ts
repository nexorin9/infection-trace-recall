/**
 * 幂等出站客户端：区域院感监测平台上报 + 两级回执分列。
 *
 * 上报是唯一推进「已生效事实」的闸门——回执号落库为终态证据。
 * 源产品 `packages/core/src/agent.ts` 的 AgentTransmitRequest{returnAck} 与
 * `packages/hl7/src/connection.ts` 的 MSA-1 ack code 表达两级回执，
 * 本产品把它落到真实出站：受理级（对端已接收）/ 应用级（已落编号）分列，
 * 只有应用级回执带上报编号（回执号）才允许推进到 reported。
 *
 * 幂等键 = case_no + 关联链版本号，作为请求头与请求体字段同时携带。
 * 凭据位：CF_INFECTION_BASE_URL / CF_INFECTION_API_TOKEN。
 */

import { checkCompleteness, type MissingItem } from './completeness.js';
import { loadWs670Map, WS670_MAP_VERSION, type Ws670Map, type Ws670Section } from './ws670-map.js';

export const INFECTION_BASE_URL_ENV = 'CF_INFECTION_BASE_URL';
export const INFECTION_API_TOKEN_ENV = 'CF_INFECTION_API_TOKEN';
export const OUTBOUND_PATH = '/api/v1/case-trace-reports';

export type ReportState = 'acceptance_only' | 'reported';

export type OutboundRecord = {
  idempotencyKey: string;
  caseNo: string;
  chainVersion: string;
  state: ReportState;
  acceptanceAck: boolean;
  applicationAck: boolean;
  receiptNo: string;
  ws670MapVersion: string;
  payload: Record<string, unknown>;
  attempts: number;
};

export type OutboundAck = {
  ack_level: 'acceptance' | 'application';
  receipt_no?: string;
  message?: string;
};

export type SendReportInput = {
  caseNo: string;
  chainVersion: string;
  record: Record<string, unknown>;
};

export type SendReportResult =
  | { ok: true; state: ReportState; receiptNo: string; idempotencyKey: string; outboundCalls: number; record: OutboundRecord }
  | {
      ok: false;
      code: 'REQUIRED_FIELD_MISSING' | 'NOT_CONFIGURED' | 'HTTP_ERROR' | 'NETWORK_ERROR' | 'ACK_INVALID';
      reason: string;
      missing?: MissingItem[];
      outboundCalls: number;
    };

/** 幂等键 = case_no + 关联链版本号。 */
export function reportIdempotencyKey(caseNo: string, chainVersion: string): string {
  return `${caseNo}|${chainVersion}`;
}

/** 按 WS 670 分区组织请求体，并同时携带幂等键与映射表版本。 */
export function buildReportPayload(
  input: SendReportInput,
  map: Ws670Map = loadWs670Map()
): Record<string, unknown> {
  const sections: Record<Ws670Section, Record<string, unknown>> = {
    case_info: {},
    infection_info: {},
    operation_info: {},
    exposure_info: {},
  };
  for (const entry of map.entries) {
    const value = input.record[entry.internalField];
    if (value !== undefined && value !== null && value !== '') {
      sections[entry.section][entry.internalField] = value;
    }
  }
  return {
    idempotency_key: reportIdempotencyKey(input.caseNo, input.chainVersion),
    case_no: input.caseNo,
    chain_version: input.chainVersion,
    ws670_map_version: map.version,
    ...sections,
  };
}

export type OutboundClientOptions = {
  baseUrl?: string;
  apiToken?: string;
  fetchImpl?: typeof fetch;
  map?: Ws670Map;
  now?: () => number;
};

export class OutboundReportClient {
  private readonly baseUrl: string;
  private readonly apiToken: string;
  private readonly fetchImpl: typeof fetch;
  private readonly map: Ws670Map;
  private readonly records = new Map<string, OutboundRecord>();

  constructor(options: OutboundClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? process.env[INFECTION_BASE_URL_ENV] ?? '').trim().replace(/\/+$/u, '');
    this.apiToken = (options.apiToken ?? process.env[INFECTION_API_TOKEN_ENV] ?? '').trim();
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.map = options.map ?? loadWs670Map();
  }

  getRecords(): readonly OutboundRecord[] {
    return [...this.records.values()];
  }

  getRecord(idempotencyKey: string): OutboundRecord | undefined {
    return this.records.get(idempotencyKey);
  }

  async send(input: SendReportInput): Promise<SendReportResult> {
    const check = checkCompleteness(input.record, this.map);
    if (!check.ok) {
      return {
        ok: false,
        code: 'REQUIRED_FIELD_MISSING',
        reason: `缺必填数据元：${check.missing.map((m) => m.linkId).join('、')}`,
        missing: check.missing,
        outboundCalls: 0,
      };
    }
    const key = reportIdempotencyKey(input.caseNo, input.chainVersion);
    const existing = this.records.get(key);
    if (existing) {
      return {
        ok: true,
        state: existing.state,
        receiptNo: existing.receiptNo,
        idempotencyKey: key,
        outboundCalls: 0,
        record: existing,
      };
    }
    if (this.baseUrl.length === 0 || this.apiToken.length === 0) {
      return {
        ok: false,
        code: 'NOT_CONFIGURED',
        reason: '未配置 CF_INFECTION_BASE_URL 或 CF_INFECTION_API_TOKEN',
        outboundCalls: 0,
      };
    }
    const payload = buildReportPayload(input, this.map);
    let status: number;
    let ack: OutboundAck;
    try {
      const response = await this.fetchImpl(`${this.baseUrl}${OUTBOUND_PATH}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.apiToken}`,
          'Idempotency-Key': key,
        },
        body: JSON.stringify(payload),
      });
      status = response.status;
      ack = (await response.json()) as OutboundAck;
    } catch (err) {
      return { ok: false, code: 'NETWORK_ERROR', reason: (err as Error).message, outboundCalls: 1 };
    }
    if (status < 200 || status >= 300) {
      return { ok: false, code: 'HTTP_ERROR', reason: `HTTP ${status}`, outboundCalls: 1 };
    }
    const acceptanceAck = ack.ack_level === 'acceptance' || ack.ack_level === 'application';
    const receiptNo = (ack.receipt_no ?? '').trim();
    const applicationAck = ack.ack_level === 'application' && receiptNo.length > 0;
    if (!acceptanceAck) {
      return { ok: false, code: 'ACK_INVALID', reason: '响应缺 ack_level，无法确认受理', outboundCalls: 1 };
    }
    if (ack.ack_level === 'application' && !applicationAck) {
      return { ok: false, code: 'ACK_INVALID', reason: '应用级回执缺 receipt_no，不得推进到 reported', outboundCalls: 1 };
    }

    const record: OutboundRecord = {
      idempotencyKey: key,
      caseNo: input.caseNo,
      chainVersion: input.chainVersion,
      state: applicationAck ? 'reported' : 'acceptance_only',
      acceptanceAck,
      applicationAck,
      receiptNo,
      ws670MapVersion: this.map.version,
      payload,
      attempts: 1,
    };
    this.records.set(key, record);
    return { ok: true, state: record.state, receiptNo, idempotencyKey: key, outboundCalls: 1, record };
  }
}

export const DEFAULT_MAP_VERSION = WS670_MAP_VERSION;
