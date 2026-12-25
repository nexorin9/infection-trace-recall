/**
 * 任务 38：幂等出站客户端 + 两级回执分列。
 * 本地协议替身，非最终对接方式。
 */

import { describe, expect, it } from 'vitest';

import { DEFAULT_WS670_MAP } from '../../src/report/ws670-map.js';
import {
  buildReportPayload,
  OutboundReportClient,
  OUTBOUND_PATH,
  reportIdempotencyKey,
  type OutboundAck,
} from '../../src/report/outbound.js';

function fullRecord(): Record<string, unknown> {
  return Object.fromEntries(
    DEFAULT_WS670_MAP.filter((e) => e.required).map((e) => [
      e.internalField,
      e.internalField === 'sameLotOrNos'
        ? ['<OR-1>']
        : e.internalField === 'nurseConfirm'
          ? true
          : `<V-${e.internalField}>`,
    ])
  );
}

function stubFetch(ack: OutboundAck, calls: Array<{ url: string; body: Record<string, unknown>; headers: Record<string, unknown> }>) {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(url),
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      headers: (init?.headers ?? {}) as Record<string, unknown>,
    });
    return new Response(JSON.stringify(ack), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}

describe('幂等出站客户端', () => {
  it('请求体按 WS 670 四分区组织，幂等键同时在请求头与请求体', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown>; headers: Record<string, unknown> }> = [];
    const client = new OutboundReportClient({
      baseUrl: 'https://example.invalid/region',
      apiToken: '<TOKEN>',
      fetchImpl: stubFetch({ ack_level: 'application', receipt_no: '<ACK-001>' }, calls),
    });
    const input = { caseNo: '<CASE-O>', chainVersion: 'chain-v1', record: fullRecord() };
    const result = await client.send(input);
    expect(result.ok).toBe(true);
    expect(calls.length).toBe(1);
    expect(calls[0]?.url).toBe(`https://example.invalid/region${OUTBOUND_PATH}`);
    expect(calls[0]?.headers['Idempotency-Key']).toBe(reportIdempotencyKey('<CASE-O>', 'chain-v1'));
    expect(calls[0]?.headers.authorization).toBe('Bearer <TOKEN>');
    const body = calls[0]?.body as Record<string, Record<string, unknown>>;
    expect(body.idempotency_key).toBe('<CASE-O>|chain-v1');
    expect(body.ws670_map_version).toBe(DEFAULT_WS670_MAP.length >= 16 ? 'ws670-map-v1' : '');
    for (const section of ['case_info', 'infection_info', 'operation_info', 'exposure_info']) {
      expect(Object.keys(body[section] as object).length).toBeGreaterThan(0);
    }
    expect(buildReportPayload(input).case_no).toBe('<CASE-O>');
  });

  it('受理级回执只表示已接收，不推进到 reported；应用级带回执号才 reported', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown>; headers: Record<string, unknown> }> = [];
    const client = new OutboundReportClient({
      baseUrl: 'https://example.invalid/region',
      apiToken: '<TOKEN>',
      fetchImpl: stubFetch({ ack_level: 'acceptance' }, calls),
    });
    const first = await client.send({ caseNo: '<CASE-A>', chainVersion: 'chain-v1', record: fullRecord() });
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.state).toBe('acceptance_only');
      expect(first.receiptNo).toBe('');
      expect(first.record.applicationAck).toBe(false);
    }
    const appClient = new OutboundReportClient({
      baseUrl: 'https://example.invalid/region',
      apiToken: '<TOKEN>',
      fetchImpl: stubFetch({ ack_level: 'application', receipt_no: '<ACK-002>' }, calls),
    });
    const second = await appClient.send({ caseNo: '<CASE-B>', chainVersion: 'chain-v1', record: fullRecord() });
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.state).toBe('reported');
      expect(second.receiptNo).toBe('<ACK-002>');
    }
    const invalid = new OutboundReportClient({
      baseUrl: 'https://example.invalid/region',
      apiToken: '<TOKEN>',
      fetchImpl: stubFetch({ ack_level: 'application' }, calls),
    });
    const third = await invalid.send({ caseNo: '<CASE-C>', chainVersion: 'chain-v1', record: fullRecord() });
    expect(third.ok).toBe(false);
  });

  it('同幂等键连投两次只产生一条上报记录且只发一次请求', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown>; headers: Record<string, unknown> }> = [];
    const client = new OutboundReportClient({
      baseUrl: 'https://example.invalid/region',
      apiToken: '<TOKEN>',
      fetchImpl: stubFetch({ ack_level: 'application', receipt_no: '<ACK-SAME>' }, calls),
    });
    const input = { caseNo: '<CASE-SAME>', chainVersion: 'chain-v1', record: fullRecord() };
    const first = await client.send(input);
    const second = await client.send(input);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.outboundCalls).toBe(0);
      expect(second.receiptNo).toBe('<ACK-SAME>');
    }
    expect(calls.length).toBe(1);
    expect(client.getRecords().length).toBe(1);
  });
});
