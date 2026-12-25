/**
 * 任务 11：LIS 微生物正式接口适配器测试。
 *
 * 文件头声明：使用本地 HTTP 协议替身服务器验证协议形状与失败路径，
 * 替身非最终对接方式；真实 CF_LIS_BASE_URL / CF_LIS_API_TOKEN 尚未实连。
 */

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it } from 'vitest';

import { bindSpecimenToCase } from '../../src/sources/binding.js';
import { LisHttpAdapter } from '../../src/sources/lis-http.js';

type Handler = (url: string, headers: Record<string, string | string[] | undefined>) => {
  status: number;
  body: unknown;
  delayMs?: number;
};

let server: Server | undefined;

async function startSubstitute(handler: Handler): Promise<string> {
  server = createServer((req, res) => {
    const reply = handler(req.url ?? '', req.headers);
    const send = () => {
      res.writeHead(reply.status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(reply.body));
    };
    if (reply.delayMs) {
      setTimeout(send, reply.delayMs);
    } else {
      send();
    }
  });
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return `http://127.0.0.1:${port}`;
}

afterEach(async () => {
  if (server) {
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    server = undefined;
  }
});

describe('LIS 微生物适配器（本地协议替身，非最终对接方式）', () => {
  it('正常路径：Bearer 与 URL 形状正确，响应映射到 CaseTraceBundle 并带 LIS 锚点', async () => {
    let seenUrl = '';
    let seenAuth = '';
    const baseUrl = await startSubstitute((url, headers) => {
      seenUrl = url;
      seenAuth = String(headers.authorization ?? '');
      return {
        status: 200,
        body: {
          code: 0,
          data: {
            specimen_no: '<SPEC-1>',
            pathogen: '金黄色葡萄球菌',
            send_date: '2024-03-07',
            report_date: '2024-03-08',
            site_desc: '膝关节切口红肿',
            case_no: '<CASE-1>',
          },
        },
      };
    });
    const adapter = new LisHttpAdapter({ baseUrl, apiToken: '<TOKEN>' });
    const result = await adapter.fetch({ specimenNo: '<SPEC-1>' });
    expect(seenUrl).toBe('/api/v1/microbiology/%3CSPEC-1%3E');
    expect(seenAuth).toBe('Bearer <TOKEN>');
    expect(result.failedRows).toEqual([]);
    expect(result.bundles[0]?.pathogen).toBe('金黄色葡萄球菌');
    expect(result.bundles[0]?.evidence[0]?.sourceFile).toBe('/api/v1/microbiology/{specimen_no}');
  });

  it('失败路径① 404 → NOT_FOUND', async () => {
    const baseUrl = await startSubstitute(() => ({ status: 404, body: { code: 404, message: 'not found' } }));
    const result = await new LisHttpAdapter({ baseUrl }).fetch({ specimenNo: '<SPEC-404>' });
    expect(result.failedRows[0]?.code).toBe('NOT_FOUND');
  });

  it('失败路径② 业务错误码 → BUSINESS_ERROR', async () => {
    const baseUrl = await startSubstitute(() => ({ status: 200, body: { code: 5001, message: 'LIS 接口维护' } }));
    const result = await new LisHttpAdapter({ baseUrl }).fetch({ specimenNo: '<SPEC-1>' });
    expect(result.failedRows[0]?.code).toBe('BUSINESS_ERROR');
    expect(result.failedRows[0]?.details).toContain('5001');
  });

  it('失败路径③ 超时 → TIMEOUT', async () => {
    const baseUrl = await startSubstitute(() => ({
      status: 200,
      body: { code: 0, data: { specimen_no: '<SPEC-1>', pathogen: 'x', send_date: '2024-03-07' } },
      delayMs: 200,
    }));
    const result = await new LisHttpAdapter({ baseUrl, timeoutMs: 20 }).fetch({ specimenNo: '<SPEC-1>' });
    expect(result.failedRows[0]?.code).toBe('TIMEOUT');
  });

  it('失败路径④ 部分成功 → PARTIAL_SUCCESS + 逐条 FIELD_MISSING', async () => {
    const baseUrl = await startSubstitute(() => ({
      status: 200,
      body: {
        code: 0,
        data: {
          partial: true,
          results: [
            { specimen_no: '<SPEC-1>', pathogen: '金黄色葡萄球菌', send_date: '2024-03-07' },
            { specimen_no: '<SPEC-1>', pathogen: '大肠埃希菌', send_date: '' },
          ],
        },
      },
    }));
    const result = await new LisHttpAdapter({ baseUrl }).fetch({ specimenNo: '<SPEC-1>' });
    expect(result.bundles.length).toBe(1);
    expect(result.failedRows.some((r) => r.code === 'FIELD_MISSING')).toBe(true);
    expect(result.failedRows.some((r) => r.code === 'PARTIAL_SUCCESS')).toBe(true);
  });

  it('失败路径⑤ 重复拉取幂等：同 specimen_no 两次只产生一条 bundle', async () => {
    let calls = 0;
    const baseUrl = await startSubstitute(() => {
      calls++;
      return {
        status: 200,
        body: { code: 0, data: { specimen_no: '<SPEC-1>', pathogen: 'x', send_date: '2024-03-07' } },
      };
    });
    const adapter = new LisHttpAdapter({ baseUrl });
    const first = await adapter.fetchSpecimens(['<SPEC-1>', '<SPEC-1>']);
    const second = await adapter.fetchSpecimens(['<SPEC-1>']);
    expect(calls).toBe(1);
    expect(first.bundles.length + second.bundles.length).toBe(1);
  });

  it('二次绑定：唯一命中绑定，多命中落歧义候选不判定', () => {
    const ok = bindSpecimenToCase('<SPEC-1>', [
      { caseNo: '<CASE-1>', orNo: '<OR-1>', sourceFile: 'his.csv', lineNo: 4 },
    ]);
    expect(ok.status).toBe('bound');
    expect(ok.orNo).toBe('<OR-1>');
    const ambiguous = bindSpecimenToCase('<SPEC-1>', [
      { caseNo: '<CASE-1>', orNo: '<OR-1>', sourceFile: 'his.csv', lineNo: 4 },
      { caseNo: '<CASE-2>', orNo: '<OR-2>', sourceFile: 'his.csv', lineNo: 5 },
    ]);
    expect(ambiguous.status).toBe('ambiguous');
    expect(ambiguous.orNo).toBe('');
    expect(ambiguous.candidates.length).toBe(2);
    expect(ambiguous.failedRow.code).toBe('BINDING_AMBIGUOUS');
  });
});
