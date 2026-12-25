/**
 * 任务 30：企业微信 adapter 出站 / 限流 / 告警合并 / 失败重试。
 */

import { describe, expect, it } from 'vitest';

import { renderCard, type CardBody } from '../../src/im/card.js';
import {
  type WeComAlert,
  WeComOutboundClient,
  toWeComMessage,
  TokenBucket,
  WECOM_RATE_LIMIT_PER_MINUTE,
} from '../../src/im/wecom.js';

function body(title: string, chainNodeTitles: string[] = ['病例', '台次', '批次', '同批台次']): CardBody {
  return renderCard({
    version: 'trace-card/1',
    header: { title, subtitle: '已关联', tone: 'primary', status: 'linked' },
    sections: [
      { kind: 'summary', title: '结论', fields: [{ label: '已关联节点', value: '4', emphasis: true }] },
      {
        kind: 'chain',
        title: '溯源链',
        nodes: chainNodeTitles.map((node, i) => ({
          key: `chain-${i}`,
          title: node,
          status: 'linked',
          fields: [{ label: '原文锚点', value: `<LEDGER>:${i + 2}` }],
          anchor: { sourceFile: '<LEDGER>', lineNo: i + 2 },
        })),
      },
    ],
    actions: [{ id: 'confirm', label: '逐条确认', kind: 'primary', value: title }],
  });
}

function fakeFetch(responses: Array<{ status: number; body: string }>) {
  const calls: Array<{ url: string; body: unknown }> = [];
  let idx = 0;
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) as unknown });
    const next = responses[Math.min(idx, responses.length - 1)] as { status: number; body: string };
    idx++;
    return new Response(next.body, { status: next.status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { impl, calls };
}

describe('企业微信 adapter 出站与保护机制', () => {
  it('正常出站请求体形状断言（template_card / horizontal_content_list / action_menu）', async () => {
    const { impl, calls } = fakeFetch([{ status: 200, body: '{"errcode":0}' }]);
    const client = new WeComOutboundClient({ webhookUrl: 'https://example.invalid/hook', fetchImpl: impl });
    const result = await client.send(toWeComMessage(body('<CASE-1>')));
    expect(result.ok).toBe(true);
    expect(calls.length).toBe(1);
    const sent = calls[0]?.body as { msgtype: string; template_card: { card_type: string; main_title: { title: string }; horizontal_content_list: unknown[]; action_menu: Array<{ key: string }> } };
    expect(sent.msgtype).toBe('template_card');
    expect(sent.template_card.card_type).toBe('text');
    expect(sent.template_card.main_title.title).toBe('<CASE-1>');
    expect(sent.template_card.horizontal_content_list.length).toBeGreaterThan(0);
    expect(sent.template_card.action_menu[0]?.key).toBe('confirm');
  });

  it('限流触发入队：20 条/分钟令牌桶耗尽后第 21 条不直接发', async () => {
    const { impl, calls } = fakeFetch(Array.from({ length: 25 }, () => ({ status: 200, body: '{"errcode":0}' })));
    const bucket = new TokenBucket({ capacity: WECOM_RATE_LIMIT_PER_MINUTE, refillPerMs: 20 / 60000 }, 1000);
    const client = new WeComOutboundClient({ webhookUrl: 'https://example.invalid/hook', fetchImpl: impl, bucket, now: () => 1000 });
    for (let i = 0; i < WECOM_RATE_LIMIT_PER_MINUTE; i++) {
      const r = await client.send(toWeComMessage(body(`<CASE-${i}>`)));
      expect(r.ok).toBe(true);
    }
    const limited = await client.send(toWeComMessage(body('<CASE-21>')));
    expect(limited.ok).toBe(false);
    if (!limited.ok) {
      expect(limited.code).toBe('RATE_LIMITED');
      expect(limited.queued).toBe(true);
    }
    expect(calls.length).toBe(WECOM_RATE_LIMIT_PER_MINUTE);
    expect(client.getQueue().length).toBe(1);
  });

  it('告警合并折叠：同批次 3 张卡只发 1 张，其余折叠为「还有 N 个节点」', async () => {
    const { impl, calls } = fakeFetch([{ status: 200, body: '{"errcode":0}' }]);
    const client = new WeComOutboundClient({ webhookUrl: 'https://example.invalid/hook', fetchImpl: impl });
    const alerts: WeComAlert[] = [
      { lotKey: '<LOT-A>', body: body('<CASE-1>', ['病例', '台次', '批次', '同批台次']) },
      { lotKey: '<LOT-A>', body: body('<CASE-2>', ['病例', '台次', '批次', '同批台次']) },
      { lotKey: '<LOT-A>', body: body('<CASE-3>', ['病例', '台次', '批次', '同批台次']) },
    ];
    const results = await client.sendMerged(alerts);
    expect(results.length).toBe(1);
    expect(calls.length).toBe(1);
    const sent = calls[0]?.body as { template_card: { horizontal_content_list: Array<{ text?: string }> } };
    const texts = sent.template_card.horizontal_content_list.map((item) => item.text ?? '').join(' | ');
    expect(texts).toContain('还有 8 个节点');
    expect(texts).toContain('同批次合并');
  });

  it('出站失败重试：非 2xx 入队、退避后重投成功、记录每次尝试', async () => {
    let now = 1000;
    const { impl, calls } = fakeFetch([
      { status: 500, body: '{"errcode":500,"errmsg":"server busy"}' },
      { status: 200, body: '{"errcode":0}' },
    ]);
    const client = new WeComOutboundClient({
      webhookUrl: 'https://example.invalid/hook',
      fetchImpl: impl,
      now: () => now,
      backoffMs: 1000,
      maxAttempts: 3,
    });
    const first = await client.send(toWeComMessage(body('<CASE-9>')), 'retry-key');
    expect(first.ok).toBe(false);
    expect(client.getQueue().length).toBe(1);
    expect(client.getQueue()[0]?.attempts).toBe(1);
    now += 1000;
    const flushed = await client.flushRetries();
    expect(flushed.length).toBe(1);
    expect(flushed[0]?.ok).toBe(true);
    expect(calls.length).toBe(2);
    expect(client.getQueue().length).toBe(0);
    expect(client.getAttemptLog().length).toBe(2);
  });

  it('超次落死信，不静默丢', async () => {
    let now = 1000;
    const { impl } = fakeFetch([{ status: 500, body: '{"errcode":500}' }]);
    const client = new WeComOutboundClient({
      webhookUrl: 'https://example.invalid/hook',
      fetchImpl: impl,
      now: () => now,
      backoffMs: 1000,
      maxAttempts: 3,
    });
    await client.send(toWeComMessage(body('<CASE-10>')), 'dead-key');
    now += 1000;
    await client.flushRetries();
    now += 2000;
    const third = await client.flushRetries();
    expect(third[0]?.code).toBe('DEAD_LETTER');
    expect(client.getDeadLetter().length).toBe(1);
    expect(client.getQueue().length).toBe(0);
  });
});
