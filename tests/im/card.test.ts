/**
 * 任务 3 · 卡片骨架的验收测试。
 *
 * 这一组断言守三条纪律：
 *
 * 1. **一份内容，两平台**——追查结果先解析成平台无关结构体（CardBody），
 *    再由企业微信 / 飞书两个 adapter 各映射一次。两边必须说的是同一件事：
 *    节点、字段值、动作按钮数都对得上。IM 平台换起来很容易，
 *    换完才发现两个群里的卡片不一样，已经发出去的消息收不回来了。
 * 2. **状态三重编码**——每个节点状态都带文字标签 + 图标名 + 语义色 + 浅底，
 *    不靠颜色单独承载含义（群里光线差、有人截图转述，只有文字靠得住）。
 * 3. **令牌之外不许有样式值**——卡片层源码里不许出现裸色值；
 *    渲染出来的每个色值都必须能在令牌真源里找到。
 *
 * 折叠与截断也在这里钉住：**被折叠的节点要计入计数并显示成「还有 N 个节点」**，
 * 不许静默消失——节点消失会让院感专职误以为「没有关联」。
 */

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  type CardBody,
  type CardBodyField,
  type CardBodyNode,
  renderCard,
} from '../../src/im/card.js';
import {
  type TraceCardInput,
  buildTraceCardAst,
  renderTraceCard,
} from '../../src/im/render.js';
import { toFeishuCard } from '../../src/im/feishu.js';
import { theme } from '../../src/im/theme.js';
import { mergeSameLotAlerts, toWeComMessage, toWeComTemplateCard } from '../../src/im/wecom.js';

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, '..', '..');

/** 卡片层源码：样式值只允许出现在令牌真源里。 */
const CARD_LAYER_FILES = [
  'src/im/card.ts',
  'src/im/wecom.ts',
  'src/im/feishu.ts',
  'src/im/render.ts',
];

/** 一张典型的追查结果卡（脱敏占位数据）。 */
const SAMPLE: TraceCardInput = {
  caseNo: 'CASE-0001',
  conclusion: '追到 2 次台次 · 同批另涉 3 台 · 共 5 人',
  headline: [
    { label: '追到台次', value: '2', emphasis: true, mono: true },
    { label: '同批另涉', value: '3', emphasis: true, mono: true },
    { label: '涉及人数', value: '5', emphasis: true, mono: true },
  ],
  chain: [
    {
      key: 'case',
      title: '感染病例',
      subtitle: '普外病区',
      status: 'linked',
      fields: [{ label: '送检日期', value: '2024-03-06' }],
    },
    {
      key: 'or',
      title: '手术台次',
      status: 'linked',
      fields: [{ label: '台次号', value: 'OR-0001' }],
    },
    {
      key: 'lot',
      title: '灭菌批次',
      status: 'linked',
      fields: [{ label: '批号', value: 'LOT-A', mono: true }],
    },
    {
      key: 'exposure',
      title: '同批台次',
      status: 'pending',
      fields: [{ label: '台次数', value: '3' }],
    },
    {
      key: 'exposure-extra',
      title: '同批台次',
      status: 'pending',
      fields: [],
    },
  ],
  unlinked: [
    {
      key: 'lis',
      title: 'LIS 微生物查询',
      status: 'failed',
      fields: [{ label: '原因码', value: 'SOURCE_UNAVAILABLE' }],
    },
  ],
  candidates: [
    {
      key: 'ambiguous',
      title: '批次候选',
      status: 'pending',
      fields: [{ label: '候选数', value: '2' }],
    },
  ],
  actions: [
    { id: 'confirm', label: '逐条确认', kind: 'primary', value: 'CASE-0001' },
    { id: 'retry', label: '重投', kind: 'secondary', value: 'CASE-0001' },
  ],
  footer: '观察窗口径 obs-window/1',
};

function allNodes(body: CardBody): CardBodyNode[] {
  return body.sections.flatMap((section) => section.nodes);
}

function allFields(body: CardBody): CardBodyField[] {
  return body.sections.flatMap((section) => [
    ...section.fields,
    ...section.nodes.flatMap((node) => node.fields),
  ]);
}

function allColors(body: CardBody): string[] {
  const colors: string[] = [body.header.color, body.header.background];
  for (const section of body.sections) {
    colors.push(section.color);
    for (const field of section.fields) {
      colors.push(field.color, field.background);
    }
    for (const node of section.nodes) {
      colors.push(node.color, node.background);
      for (const field of node.fields) {
        colors.push(field.color, field.background);
      }
    }
  }
  return colors;
}

describe('卡片 AST → 平台无关结构体', () => {
  it('标题、结论与关键数字都落到位，关键数字用更大的字号档', () => {
    const body = renderTraceCard(SAMPLE);
    expect(body.header.title).toBe('追查 CASE-0001');
    expect(body.header.subtitle).toBe(SAMPLE.conclusion);

    const summary = body.sections.find((section) => section.kind === 'summary');
    expect(summary).toBeDefined();
    expect(summary?.fields).toHaveLength(3);
    expect(summary?.fields[0]?.emphasis).toBe(true);
    expect(summary?.fields[0]?.fontSize).toBe('xl');
    expect(summary?.fields[0]?.color).toBe(theme.color.primary);
  });

  it('三段（关联结论 / 未关联上的节点 / 待人工确认的候选）都不缺', () => {
    const body = renderTraceCard(SAMPLE);
    const kinds = body.sections.map((section) => section.kind);
    expect(kinds).toContain('summary');
    expect(kinds).toContain('chain');
    expect(kinds).toContain('unlinked');
    expect(kinds).toContain('candidates');
  });

  it('节点状态渲染成「文字标签 + 图标名 + 语义色 + 浅底」四件套', () => {
    const body = renderTraceCard(SAMPLE);
    const failed = allNodes(body).find((node) => node.status === 'failed');
    expect(failed).toBeDefined();
    expect(failed?.statusLabel).toBe('取回失败');
    expect(failed?.statusIcon).toBe('circle-x');
    expect(failed?.color).toBe(theme.color.danger);
    expect(failed?.background).toBe(theme.color.dangerSoft);

    const linked = allNodes(body).find((node) => node.status === 'linked');
    expect(linked?.statusLabel).toBe('已关联');
    expect(linked?.color).toBe(theme.color.success);
  });

  it('链上节点超过折叠阈值时保留前 N 条，其余计入 collapsed 而不是消失', () => {
    const body = renderTraceCard(SAMPLE);
    const chain = body.sections.find((section) => section.kind === 'chain');
    expect(chain?.nodes).toHaveLength(theme.card.collapseAfter);
    expect(chain?.collapsed).toBe(SAMPLE.chain.length - theme.card.collapseAfter);
    expect(chain?.nodes.some((node) => node.key === 'exposure-extra')).toBe(false);
  });

  it('字段行超过上限时截断并计数', () => {
    const many = Array.from({ length: theme.card.maxFieldRows + 8 }, (_, index) => ({
      label: `字段${index}`,
      value: `值${index}`,
    }));
    const ast = buildTraceCardAst({
      caseNo: 'CASE-0002',
      conclusion: '字段行上限测试',
      headline: many,
      chain: [],
    });
    const body = renderCard(ast);
    const summary = body.sections[0];
    expect(summary?.fields).toHaveLength(theme.card.maxFieldRows);
    expect(summary?.collapsed).toBe(8);
  });

  it('渲染是纯函数：不改入参，两次渲染结果逐字段相同', () => {
    const ast = buildTraceCardAst(SAMPLE);
    const before = JSON.stringify(ast);
    const first = renderCard(ast);
    const second = renderCard(ast);
    expect(JSON.stringify(ast)).toBe(before);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
  });

  it('一步渲染（renderTraceCard）与两步渲染（buildTraceCardAst → renderCard）结果一致', () => {
    expect(JSON.stringify(renderTraceCard(SAMPLE))).toBe(
      JSON.stringify(renderCard(buildTraceCardAst(SAMPLE)))
    );
  });

  it('节点原文锚点在本层留空，由业务任务填', () => {
    const body = renderTraceCard(SAMPLE);
    for (const node of allNodes(body)) {
      expect(node.anchor).toBeUndefined();
    }
  });
});

describe('两个平台 adapter 对同一张卡的字段名映射', () => {
  it('企业微信：映射到 template_card 的 main_title / horizontal_content_list / action_menu', () => {
    const body = renderTraceCard(SAMPLE);
    const message = toWeComMessage(body);

    expect(message.msgtype).toBe('template_card');
    expect(message.template_card.card_type).toBe('text');
    expect(message.template_card.main_title.title).toBe(body.header.title);
    expect(message.template_card.main_title.desc).toBe(body.header.subtitle);

    const texts = message.template_card.horizontal_content_list.map((item) => item.text ?? '');
    expect(texts.some((text) => text.includes('台次号：OR-0001'))).toBe(true);
    expect(texts.some((text) => text.includes('未关联上的节点'))).toBe(true);
    expect(texts.some((text) => text.includes('还有'))).toBe(true);
    expect(texts.some((text) => text.includes('原因码：SOURCE_UNAVAILABLE'))).toBe(true);

    expect(message.template_card.action_menu.map((action) => action.key)).toEqual([
      'confirm',
      'retry',
    ]);
    expect(message.template_card.action_menu[0]?.text).toBe('逐条确认');
  });

  it('飞书：映射到 header / elements / action，按钮带回调 value', () => {
    const body = renderTraceCard(SAMPLE);
    const card = toFeishuCard(body);

    expect(card.header.title.content).toBe(body.header.title);
    expect(card.header.subtitle?.content).toBe(body.header.subtitle);
    // 有取回失败的节点 → 头部模板走 danger。
    expect(card.header.template).toBe('red');

    const action = card.elements.find((element) => element.tag === 'action');
    expect(action).toBeDefined();
    const buttons = action?.tag === 'action' ? action.actions : [];
    expect(buttons).toHaveLength(2);
    expect(buttons[0]?.value).toEqual({ action_id: 'confirm', action_value: 'CASE-0001' });
    expect(buttons[0]?.type).toBe('primary');
    expect(buttons[1]?.type).toBe('default');
  });

  it('两平台语义等价：节点标题、字段值、动作按钮数两边都在', () => {
    const body = renderTraceCard(SAMPLE);
    const wecomText = JSON.stringify(toWeComTemplateCard(body));
    const feishuText = JSON.stringify(toFeishuCard(body));

    for (const node of allNodes(body)) {
      expect(wecomText).toContain(node.title);
      expect(feishuText).toContain(node.title);
    }
    for (const field of allFields(body)) {
      expect(wecomText).toContain(field.value);
      expect(feishuText).toContain(field.value);
    }
    expect(toWeComTemplateCard(body).action_menu).toHaveLength(body.actions.length);
    const feishuAction = toFeishuCard(body).elements.find((element) => element.tag === 'action');
    expect(feishuAction?.tag === 'action' ? feishuAction.actions.length : 0).toBe(body.actions.length);
  });

  it('企业微信模板卡片没有表格：字段降级成「标签：值」的字段行，节点带状态标签', () => {
    const body = renderTraceCard(SAMPLE);
    const card = toWeComTemplateCard(body);
    const texts = card.horizontal_content_list.map((item) => item.text ?? '');

    // 字段没有丢标签：每个字段值都以「标签：值」的形态出现。
    for (const field of allFields(body)) {
      expect(texts.some((text) => text === `${field.label}：${field.value}`)).toBe(true);
    }
    // 节点没有丢状态：标题与状态标签同框，颜色不单独承载含义。
    for (const node of allNodes(body)) {
      expect(texts.some((text) => text.includes(node.title) && text.includes(node.statusLabel))).toBe(true);
    }
    // 关键数字用更大的字号档。
    expect(card.horizontal_content_list.some((item) => item.font_size === 'medium' || item.font_size === 'large')).toBe(true);
  });
});

describe('同批次告警合并：只发一张卡，其余折叠', () => {
  it('同 lotKey 的两张卡合并成一张，节点超阈值计入折叠计数', () => {
    const body = renderTraceCard(SAMPLE);
    const merged = mergeSameLotAlerts([
      { lotKey: 'LOT-A', body },
      { lotKey: 'LOT-A', body },
      { lotKey: 'LOT-B', body },
    ]);
    expect(merged).toHaveLength(2);

    const first = merged[0];
    const chain = first?.body.sections.find((section) => section.kind === 'chain');
    expect(chain?.nodes).toHaveLength(theme.card.collapseAfter);
    expect(chain?.collapsed).toBeGreaterThan(0);
    expect(first?.body.sections.some((section) => section.title === '同批次合并')).toBe(true);
  });
});

describe('卡片层只用令牌，不出现裸色值', () => {
  it('卡片层源码里没有十六进制色值与颜色函数', () => {
    for (const file of CARD_LAYER_FILES) {
      const content = readFileSync(join(projectRoot, file), 'utf-8');
      expect(content, file).not.toMatch(/#[0-9a-fA-F]{3,8}\b/u);
      expect(content, file).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\(/u);
    }
  });

  it('卡片层源码里没有 emoji 当图标', () => {
    for (const file of CARD_LAYER_FILES) {
      const content = readFileSync(join(projectRoot, file), 'utf-8');
      expect(content, file).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u);
    }
  });

  it('渲染出来的每个色值都能在令牌真源里找到', () => {
    const body = renderTraceCard(SAMPLE);
    const tokenColors = new Set(Object.values(theme.color));
    for (const color of allColors(body)) {
      expect(tokenColors.has(color)).toBe(true);
    }
  });

  it('版式尺寸取自令牌：间距与字号都在阶梯内', () => {
    const body = renderTraceCard(SAMPLE);
    const spaces = Object.values(theme.space);
    const sizes = Object.values(theme.fontSize);
    expect(spaces).toContain(body.layout.sectionGapPx);
    expect(spaces).toContain(body.layout.itemGapPx);
    expect(sizes).toContain(body.layout.titleFontSizePx);
    expect(sizes).toContain(body.layout.bodyFontSizePx);
    expect(Object.values(theme.radius)).toContain(body.layout.radiusPx);

    for (const field of allFields(body)) {
      expect(sizes).toContain(theme.fontSize[field.fontSize]);
    }
  });
});
