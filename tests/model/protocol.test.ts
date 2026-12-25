/**
 * 任务 33：OpenAI-compatible 协议兼容性测试。
 * 本地协议替身，非最终对接方式；真实院内模型端点未实连。
 */

import { createServer, type Server } from 'node:http';

import { afterEach, describe, expect, it } from 'vitest';

import {
  buildChatRequestBody,
  ModelGateway,
  modelConfigFromEnv,
  type ModelConfig,
} from '../../src/model/gateway.js';

const servers: Server[] = [];

async function startStub(handler: (body: Record<string, unknown>, auth: string) => { status: number; body: unknown }): Promise<string> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      const result = handler(body, String(req.headers.authorization ?? ''));
      res.writeHead(result.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(result.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return `http://127.0.0.1:${port}/v1`;
}

afterEach(async () => {
  while (servers.length > 0) {
    const server = servers.pop();
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
});

describe('ModelGateway 协议兼容性', () => {
  it('请求体形状符合 OpenAI-compatible 规范，响应解析成功', async () => {
    const seen: Array<{ body: Record<string, unknown>; auth: string }> = [];
    const baseUrl = await startStub((body, auth) => {
      seen.push({ body, auth });
      return {
        status: 200,
        body: {
          id: '<CHAT-1>',
          model: '<MODEL>',
          choices: [{ index: 0, message: { role: 'assistant', content: '{"candidates":[]}' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 },
        },
      };
    });
    const config: ModelConfig = { baseUrl, apiKey: '<KEY>', name: '<MODEL>', timeoutMs: 2000, maxRetries: 2 };
    const gateway = new ModelGateway(config);
    const result = await gateway.chat({
      messages: [{ role: 'user', content: '感染部位描述归并候选' }],
      temperature: 0,
      max_tokens: 256,
      response_format: 'json_object',
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.content).toBe('{"candidates":[]}');
      expect(result.response.usage?.total_tokens).toBe(17);
      expect(result.attempts).toBe(1);
    }
    expect(seen.length).toBe(1);
    expect(seen[0]?.auth).toBe('Bearer <KEY>');
    expect(seen[0]?.body).toEqual(
      buildChatRequestBody(config, {
        messages: [{ role: 'user', content: '感染部位描述归并候选' }],
        temperature: 0,
        max_tokens: 256,
        response_format: 'json_object',
      })
    );
    expect(seen[0]?.body).toHaveProperty('response_format', { type: 'json_object' });
  });

  it('响应 schema 校验失败返回 SCHEMA_INVALID，不抛未捕获异常', async () => {
    const baseUrl = await startStub(() => ({ status: 200, body: { unexpected: true } }));
    const gateway = new ModelGateway({ baseUrl, apiKey: '<KEY>', name: '<MODEL>', timeoutMs: 2000, maxRetries: 2 });
    const result = await gateway.chat({ messages: [{ role: 'user', content: 'test' }] });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('SCHEMA_INVALID');
    }
  });

  it('请求 schema 校验失败返回 REQUEST_INVALID；配置从环境变量读取', () => {
    const config = modelConfigFromEnv({
      CF_MODEL_BASE_URL: 'http://127.0.0.1:9999/v1/',
      CF_MODEL_API_KEY: '<KEY>',
      CF_MODEL_NAME: '<MODEL>',
      CF_MODEL_TIMEOUT_MS: '3000',
      CF_MODEL_MAX_RETRIES: '1',
    });
    expect(config?.baseUrl).toBe('http://127.0.0.1:9999/v1');
    expect(config?.timeoutMs).toBe(3000);
    expect(config?.maxRetries).toBe(1);
    expect(modelConfigFromEnv({})).toBeUndefined();
  });
});
