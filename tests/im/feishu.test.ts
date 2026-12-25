/**
 * 任务 31：飞书 adapter 出站 + 按钮回调字段映射 + 两平台语义等价。
 */

import { describe, expect, it } from 'vitest';

import { renderCard, type CardBody } from '../../src/im/card.js';
import {
  FeishuOutboundClient,
  parseFeishuButtonCallback,
  toFeishuCard,
  toFeishuMessage,
} from '../../src/im/feishu.js';
import { toWeComMessage } from '../../src/im/wecom.js';

function sampleBody(): CardBody {
  return renderCard({
    version: 'trace-card/1',
    header: { title: '追查 <CASE-F>', subtitle: '四节点全部关联，可逐条确认', tone: 'primary', status: 'linked' },
    sections: [
      { kind: 'summary', title: '结论', fields: [{ label: '已关联节点', value: '4', emphasis: true }] },
      {
        kind: 'chain',
        title: '溯源链',
        nodes: ['病例', '台次', '批次', '同批台次'].map((node, i) => ({
          key: `chain-${node}`,
          title: node,
          status: 'linked',
          fields: [{ label: '原文锚点', value: `<LEDGER>:${i + 2}`, mono: true }],
          anchor: { sourceFile: '<LEDGER>', lineNo: i + 2 },
        })),
      },
      { kind: 'unlinked', title: '未关联上的节点', fields: [{ label: '状态', value: '无未关联节点' }] },
      { kind: 'candidates', title: '待人工确认的候选', fields: [{ label: '状态', value: '无候选' }] },
    ],
    actions: [
      { id: 'confirm', label: '逐条确认', kind: 'primary', value: '<CASE-F>' },
      { id: 'retry', label: '重投', kind: 'secondary', value: '<CASE-F>' },
    ],
    footer: { text: 'chain-v1' },
  });
}

describe('飞书 adapter', () => {
  it('出站结构断言：msg_type=interactive、header / elements / action 齐备', async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push(String(init?.body ?? ''));
      return new Response('{"code":0,"msg":"success"}', { status: 200 });
    }) as typeof fetch;
    const client = new FeishuOutboundClient({ webhookUrl: 'https://example.invalid/feishu', fetchImpl });
    const result = await client.send(sampleBody());
    expect(result.ok).toBe(true);
    expect(calls.length).toBe(1);
    const sent = JSON.parse(calls[0] as string) as {
      msg_type: string;
      card: {
        header: { template: string; title: { content: string } };
        elements: Array<{ tag: string; actions?: Array<{ value: Record<string, string> }> }>;
      };
    };
    expect(sent.msg_type).toBe('interactive');
    expect(sent.card.header.title.content).toBe('追查 <CASE-F>');
    expect(sent.card.elements.some((e) => e.tag === 'action')).toBe(true);
  });

  it('按钮 value 映射断言：与任务 29 回调载荷同形', () => {
    const body = sampleBody();
    const card = toFeishuCard(body);
    const action = card.elements.find((e) => e.tag === 'action');
    const button = action?.tag === 'action' ? action.actions[0] : undefined;
    expect(button?.value).toEqual({ action_id: 'confirm', action_value: '<CASE-F>' });
    const mapped = parseFeishuButtonCallback({
      action: { value: button?.value as Record<string, string> },
      open_id: '<OPENER>',
      event_id: '<EVT-1>',
    });
    expect(mapped).toEqual({
      idempotency_key: '<EVT-1>',
      action_id: 'confirm',
      action_value: '<CASE-F>',
      actor: '<OPENER>',
    });
    expect(() => parseFeishuButtonCallback({ value: {} })).toThrow(/FEISHU_CALLBACK_INVALID/u);
  });

  it('同一 CardBody 经企微与飞书两平台语义等价：节点数 / 状态列 / 动作按钮一致', () => {
    const body = sampleBody();
    const wecom = toWeComMessage(body).template_card;
    const feishu = toFeishuMessage(body).card;
    const wecomNodeItems = wecom.horizontal_content_list.filter((item) =>
      /^[①②③④] /u.test(item.text ?? '')
    );
    const feishuNodeItems = feishu.elements.filter((element) =>
      element.tag === 'div' && /^\*\*[①②③④] /u.test(element.text?.content ?? '')
    );
    expect(wecomNodeItems.length).toBe(4);
    expect(feishuNodeItems.length).toBe(4);
    // 两平台节点标题与状态标签一致（飞书用 ** 加粗与全角空格排版）。
    const normalize = (text: string): string =>
      text.replace(/\*\*/gu, '').replace(/　/gu, ' ').trim();
    const nodeTitle = (text: string): string =>
      (/^[①②③④] [^ ·]+/u.exec(normalize(text)) ?? [''])[0] as string;
    const wecomTexts = wecomNodeItems.map((item) => item.text ?? '');
    const feishuTexts = feishuNodeItems.map((element) =>
      element.tag === 'div' ? element.text?.content ?? '' : ''
    );
    expect(wecomTexts.map(nodeTitle)).toEqual(feishuTexts.map(nodeTitle));
    for (const text of [...wecomTexts, ...feishuTexts]) {
      expect(text).toContain(body.header.statusLabel);
    }
    const wecomActions = wecom.action_menu.map((a) => a.key);
    const feishuActions = feishu.elements
      .flatMap((e) => (e.tag === 'action' ? e.actions : []))
      .map((b) => b.value.action_id);
    expect(wecomActions).toEqual(feishuActions);
    expect(wecomActions.length).toBe(2);
    expect(body.header.statusLabel).toBe('已关联');
  });
});
