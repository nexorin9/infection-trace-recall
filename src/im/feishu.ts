/**
 * 飞书交互卡片 adapter。
 *
 * 与企业微信 adapter 平级：同样只做「CardBody → 平台字段名」的映射，
 * 不碰追查逻辑、不碰令牌取值。两平台共用一份 CardBody，因此同一件事
 * 在两个群里说的是同一套话——只是字段名与排版载体不同。
 *
 * 飞书交互卡片的结构：
 * - `config`：`wide_screen_mode`（宽屏）、`enable_forward`（允许转发）、`update_multi`（可更新）；
 * - `header`：`template`（颜色模板）+ `title` + `subtitle`；
 * - `elements`：内容元素数组，常见 `div`（文本 / 两栏字段）、`hr`（分隔线）、
 *   `note`（脚注）、`action`（按钮组）；
 * - 按钮回调：`button.value` 里的内容会原样回传给回调处理端。
 *
 * 飞书侧没有企微那套 0–9 调色板位，颜色靠 `header.template` 与 `button.type` 表达，
 * 所以语义色 → 模板名的映射表独立维护，同样是可替换的单一真源。
 */

import { type CardAction, type CardBody, type CardBodyNode, type CardBodySection } from './card.js';
import { type FontSizeKey, type Tone, theme } from './theme.js';

/** 飞书卡片头部的颜色模板名。 */
export type FeishuHeaderTemplate =
  | 'blue'
  | 'wathet'
  | 'turquoise'
  | 'green'
  | 'yellow'
  | 'orange'
  | 'red'
  | 'carmine'
  | 'violet'
  | 'purple'
  | 'indigo'
  | 'grey';

/** 飞书文本标签：`plain_text` 是纯文本，`lark_md` 支持加粗等轻量标记。 */
export type FeishuText = {
  tag: 'plain_text' | 'lark_md';
  content: string;
};

/** 两栏字段里的一栏。 */
export type FeishuDivField = {
  is_short: boolean;
  text: FeishuText;
};

export type FeishuDivElement = {
  tag: 'div';
  text?: FeishuText;
  fields?: FeishuDivField[];
};

export type FeishuHrElement = {
  tag: 'hr';
};

export type FeishuNoteElement = {
  tag: 'note';
  elements: FeishuText[];
};

export type FeishuButtonType = 'default' | 'primary' | 'danger';

export type FeishuButton = {
  tag: 'button';
  text: { tag: 'plain_text'; content: string };
  type: FeishuButtonType;
  value: Record<string, string>;
  url?: string;
};

export type FeishuActionElement = {
  tag: 'action';
  actions: FeishuButton[];
};

export type FeishuElement =
  | FeishuDivElement
  | FeishuHrElement
  | FeishuNoteElement
  | FeishuActionElement;

export type FeishuCard = {
  config: {
    wide_screen_mode: boolean;
    enable_forward: boolean;
    update_multi: boolean;
  };
  header: {
    template: FeishuHeaderTemplate;
    title: FeishuText;
    subtitle?: FeishuText;
  };
  elements: FeishuElement[];
};

/**
 * 语义色 → 飞书头部模板。
 *
 * 飞书按整张卡片的语义选一个模板色，所以这里取「该卡片最重的那个语义」：
 * 有失败节点走 danger，有待确认候选走 warning，其余走 primary。
 */
const FEISHU_TEMPLATE: Record<Tone, FeishuHeaderTemplate> = {
  primary: 'blue',
  info: 'blue',
  success: 'green',
  warning: 'yellow',
  danger: 'red',
  text: 'indigo',
  textMuted: 'grey',
};

/** 动作种类 → 飞书按钮类型。 */
const FEISHU_BUTTON_TYPE: Record<CardAction['kind'], FeishuButtonType> = {
  primary: 'primary',
  secondary: 'default',
  danger: 'danger',
};

/** 溯源链节点的序号标记。超出四个的部分会被折叠，不会走到这里。 */
const NODE_GLYPHS = ['①', '②', '③', '④'] as const;

/** 语义色 → 飞书模板名。 */
export function feishuToneTemplate(tone: Tone): FeishuHeaderTemplate {
  return FEISHU_TEMPLATE[tone];
}

/**
 * 按钮回调参数。
 *
 * 回调处理端（任务 29）按这两个字段定位动作：`action_id` 是动作标识，
 * `action_value` 是业务参数（病例号 / 条目号）。只带这两个，不把整张卡片回传。
 */
export function feishuButtonValue(action: CardAction): Record<string, string> {
  return { action_id: action.id, action_value: action.value };
}

/** 字段行 → 两栏字段。飞书两栏并排，所以字段行比企微更省地方。 */
function fieldElements(fields: readonly { label: string; value: string; emphasis: boolean }[]): FeishuDivElement[] {
  if (fields.length === 0) {
    return [];
  }
  return [
    {
      tag: 'div',
      fields: fields.map((field) => ({
        is_short: true,
        text: {
          tag: 'lark_md',
          content: `**${field.label}**\n${field.value}`,
        },
      })),
    },
  ];
}

/** 节点 → 标题行 + 字段行。 */
function nodeElements(node: CardBodyNode, index: number): FeishuElement[] {
  const glyph = NODE_GLYPHS[index] ?? `${index + 1}.`;
  const subtitle = node.subtitle === '' ? '' : ` · ${node.subtitle}`;
  const head: FeishuDivElement = {
    tag: 'div',
    text: {
      tag: 'lark_md',
      content: `**${glyph} ${node.title}${subtitle}**　${node.statusLabel}`,
    },
  };
  return [head, ...fieldElements(node.fields)];
}

/** 段落 → 元素列表。 */
function sectionElements(section: CardBodySection): FeishuElement[] {
  const elements: FeishuElement[] = [];
  if (section.kind !== 'summary') {
    elements.push({ tag: 'hr' });
    elements.push({
      tag: 'div',
      text: { tag: 'lark_md', content: `**${section.title}**` },
    });
  }
  elements.push(...fieldElements(section.fields));
  section.nodes.forEach((node, index) => {
    elements.push(...nodeElements(node, index));
  });
  if (section.collapsed > 0) {
    elements.push({
      tag: 'div',
      text: { tag: 'lark_md', content: `还有 ${section.collapsed} 个节点` },
    });
  }
  return elements;
}

/**
 * CardBody → 飞书交互卡片。
 *
 * 头部模板按卡片最重的语义挑：失败节点 → danger，待确认候选 → warning，
 * 其余 → primary。一张卡只有一个模板色，不会出现两个同权重主角。
 */
export function toFeishuCard(body: CardBody): FeishuCard {
  const elements: FeishuElement[] = [];
  for (const section of body.sections) {
    elements.push(...sectionElements(section));
  }
  if (body.footer !== undefined) {
    elements.push({ tag: 'note', elements: [{ tag: 'plain_text', content: body.footer.text }] });
  }
  if (body.actions.length > 0) {
    elements.push({
      tag: 'action',
      actions: body.actions.map((action) => ({
        tag: 'button',
        text: { tag: 'plain_text', content: action.label },
        type: FEISHU_BUTTON_TYPE[action.kind],
        value: feishuButtonValue(action),
      })),
    });
  }

  const template = pickHeaderTemplate(body);
  const card: FeishuCard = {
    config: {
      wide_screen_mode: true,
      enable_forward: false,
      update_multi: true,
    },
    header: {
      template,
      title: { tag: 'plain_text', content: body.header.title },
    },
    elements,
  };
  if (body.header.subtitle !== '') {
    card.header.subtitle = { tag: 'plain_text', content: body.header.subtitle };
  }
  return card;
}

/**
 * 挑头部模板色：按「失败 > 待确认 > 其余」的优先级取最重的一个语义。
 * 只用令牌里的语义色，不引入平台自有色值。
 */
function pickHeaderTemplate(body: CardBody): FeishuHeaderTemplate {
  const hasFailed = body.sections.some((section) =>
    section.nodes.some((node) => node.status === 'failed')
  );
  if (hasFailed) {
    return FEISHU_TEMPLATE.danger;
  }
  const hasPending = body.sections.some((section) =>
    section.nodes.some((node) => node.status === 'pending')
  );
  if (hasPending) {
    return FEISHU_TEMPLATE.warning;
  }
  return FEISHU_TEMPLATE[body.header.tone];
}

/**
 * 字号令牌 → 飞书强调档。
 *
 * 飞书卡片没有像素字号旋钮，层级靠「加粗 / 不加粗 + 分段 + 分隔线」表达，
 * 所以这里只回答一个问题：这个字段是不是关键数字（唯一主角）。
 */
export function feishuEmphasis(fontSize: FontSizeKey, emphasis: boolean): boolean {
  return emphasis || theme.fontSize[fontSize] === theme.fontSize.xl;
}

/** 飞书群机器人出站 webhook 环境变量。 */
export const FEISHU_WEBHOOK_URL_ENV = 'CF_FEISHU_WEBHOOK_URL';

export type FeishuOutboundMessage = {
  msg_type: 'interactive';
  card: FeishuCard;
};

/** CardBody → 飞书出站消息。 */
export function toFeishuMessage(body: CardBody): FeishuOutboundMessage {
  return { msg_type: 'interactive', card: toFeishuCard(body) };
}

export type FeishuCallbackEvent = {
  action?: { value?: Record<string, string> };
  /** 飞书 v1 群机器人回调直接把 value 放在顶层。 */
  value?: Record<string, string>;
  open_id?: string;
  user_id?: string;
  event_id?: string;
};

/** 飞书按钮回调字段映射：button.value → 任务 29 回调处理器的统一载荷。 */
export function parseFeishuButtonCallback(event: FeishuCallbackEvent): {
  idempotency_key: string;
  action_id: string;
  action_value: string;
  actor: string;
} {
  const value = event.action?.value ?? event.value ?? {};
  const actionId = value.action_id ?? '';
  const actionValue = value.action_value ?? '';
  if (actionId.length === 0) {
    throw new Error('FEISHU_CALLBACK_INVALID: 按钮 value 缺 action_id');
  }
  const actor = event.open_id ?? event.user_id ?? '';
  return {
    idempotency_key: event.event_id ?? `${actionId}:${actionValue}:${actor}`,
    action_id: actionId,
    action_value: actionValue,
    actor,
  };
}

/** 飞书出站客户端：把同一份 CardBody 以交互卡片发到飞书群。 */
export class FeishuOutboundClient {
  private readonly webhookUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: { webhookUrl?: string; fetchImpl?: typeof fetch } = {}) {
    this.webhookUrl = (options.webhookUrl ?? process.env[FEISHU_WEBHOOK_URL_ENV] ?? '').trim();
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async send(body: CardBody): Promise<{ ok: true; status: number } | { ok: false; code: string; reason: string }> {
    if (this.webhookUrl.length === 0) {
      return { ok: false, code: 'WEBHOOK_NOT_CONFIGURED', reason: '未配置 CF_FEISHU_WEBHOOK_URL' };
    }
    try {
      const response = await this.fetchImpl(this.webhookUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(toFeishuMessage(body)),
      });
      const text = await response.text();
      let parsed: { code?: number; StatusCode?: number; msg?: string } = {};
      try {
        parsed = JSON.parse(text) as { code?: number; StatusCode?: number; msg?: string };
      } catch {
        parsed = { msg: text };
      }
      const code = parsed.code ?? parsed.StatusCode ?? (response.ok ? 0 : response.status);
      if (response.ok && code === 0) {
        return { ok: true, status: response.status };
      }
      return { ok: false, code: `FEISHU_OUTBOUND_${code}`, reason: parsed.msg ?? `HTTP ${response.status}` };
    } catch (err) {
      return { ok: false, code: 'NETWORK_ERROR', reason: (err as Error).message };
    }
  }
}
