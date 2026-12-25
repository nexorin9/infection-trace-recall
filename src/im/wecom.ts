/**
 * 企业微信群机器人 `template_card` adapter。
 *
 * 只做一件事：把平台无关的 CardBody 映射成企业微信的字段名。
 * 追查逻辑、状态语义、令牌取值都不在这里——那部分在 `card.ts` 与 `theme.ts`。
 * 换 IM 网关、换调色板、换按钮样式，只改本文件的映射表，不动业务代码。
 *
 * 企业微信模板卡片的结构（节选，与院内群机器人文档一致）：
 * - `main_title`：`title` + `desc`（主标题与副标题）；
 * - `sub_title_text`：卡片顶部第三行；
 * - `horizontal_content_list`：左中右三栏内容项，`type` 取 `text` / `hr`；
 *   `text` 项可带 `font_size`（`default` / `normal` / `medium` / `large`）、
 *   `color`（0–9 调色板位）与 `bold`；
 * - `action_menu`：卡片底部动作项，`key` 会随按钮回调带回来。
 *
 * 企微 markdown 不支持表格 / 分隔线 / 代码块，所以**表格一律降级成字段行**
 * （`标签：值`），分段靠序号与分隔项——这条来自 `docs/DESIGN.md` 的卡片信息层级。
 *
 * 机制同构说明（源产品 → 本产品）：
 * 源产品按地址前缀把端点分派到不同通道实现（`packages/agent/src/channel.ts`
 * 的 `getChannelType()`），通道抽象只管「怎么发」，不管「发什么」。
 * 本产品同构：CardBody 是「发什么」，本 adapter 是「怎么发」，两者分开。
 */

import { type CardAction, type CardBody, type CardBodyField, type CardBodyNode, type CardBodySection } from './card.js';
import { type FontSizeKey, type Tone, theme, toneColor, toneSoftColor } from './theme.js';

/** 企业微信模板卡片的调色板位（0–9）。语义色 → 调色板位的映射表可替换。 */
export type WeComColorIndex = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

/** 企业微信模板卡片的字号枚举。 */
export type WeComFontSize = 'default' | 'normal' | 'medium' | 'large';

/** 内容项类型：`text` 是内容，`hr` 是分隔。 */
export type WeComItemType = 'text' | 'hr';

/** `horizontal_content_list` 里的一项。 */
export type WeComCardItem = {
  type: WeComItemType;
  text?: string;
  font_size?: WeComFontSize;
  color?: WeComColorIndex;
  bold?: boolean;
};

/** `action_menu` 里的一项。`key` 会随按钮回调带回来，是本产品的动作幂等键来源。 */
export type WeComActionMenuItem = {
  type: 'text_or_link' | 'button';
  text: string;
  key: string;
  style?: number;
  url?: string;
};

/** 企业微信模板卡片体。 */
export type WeComTemplateCard = {
  card_type: 'text';
  main_title: { title: string; desc?: string };
  sub_title_text?: string;
  horizontal_content_list: WeComCardItem[];
  action_menu: WeComActionMenuItem[];
};

/** 群机器人出站消息。 */
export type WeComMessage = {
  msgtype: 'template_card';
  template_card: WeComTemplateCard;
};

/**
 * 语义色 → 企业微信调色板位。
 *
 * 调色板位是平台枚举，不是自由色值；映射表集中在这里，院内若换 IM 网关改调色板，
 * 只改这张表即可，CardBody 与追查逻辑不受影响。
 */
const WECOM_COLOR: Record<Tone, WeComColorIndex> = {
  primary: 0,
  info: 0,
  success: 1,
  warning: 2,
  danger: 4,
  text: 9,
  textMuted: 8,
};

/**
 * 动作种类 → 企业微信按钮样式位。
 *
 * `secondary` 不带 style（走平台默认），避免两个同权重按钮出现在同一张卡上
 * （一屏一个主角：全卡只允许一个 primary）。
 */
const WECOM_ACTION_STYLE: Record<CardAction['kind'], number | undefined> = {
  primary: 1,
  secondary: undefined,
  danger: 2,
};

/** 溯源链节点的序号标记。超出四个的部分会被折叠，不会走到这里。 */
const NODE_GLYPHS = ['①', '②', '③', '④'] as const;

/**
 * 字号令牌 → 企业微信字号枚举。
 *
 * 映射按令牌取值逐档比较得出，不写死像素数：改字号阶梯时这张表自动跟着走。
 */
export function wecomFontSize(size: FontSizeKey): WeComFontSize {
  const px = theme.fontSize[size];
  if (px <= theme.fontSize.xs) {
    return 'default';
  }
  if (px <= theme.fontSize.base) {
    return 'normal';
  }
  if (px <= theme.fontSize.xl) {
    return 'medium';
  }
  return 'large';
}

/** 语义色 → 企业微信调色板位。 */
export function wecomToneColor(tone: Tone): WeComColorIndex {
  return WECOM_COLOR[tone];
}

/** 字段行 → 一条 `text` 内容项。企微没有表格，字段一律降级成「标签：值」。 */
function fieldItem(field: CardBodyField): WeComCardItem {
  return {
    type: 'text',
    text: `${field.label}：${field.value}`,
    font_size: wecomFontSize(field.fontSize),
    color: wecomToneColor(field.tone),
    bold: field.emphasis,
  };
}

/** 节点标题项：序号 + 节点名 + 状态标签（状态不靠颜色单独承载，文字必须带）。 */
function nodeItem(node: CardBodyNode, index: number): WeComCardItem {
  const glyph = NODE_GLYPHS[index] ?? `${index + 1}.`;
  const subtitle = node.subtitle === '' ? '' : ` · ${node.subtitle}`;
  return {
    type: 'text',
    text: `${glyph} ${node.title}${subtitle} · ${node.statusLabel}`,
    font_size: wecomFontSize('sm'),
    color: wecomToneColor(node.tone),
    bold: true,
  };
}

/** 段落 → 内容项列表。 */
function sectionItems(section: CardBodySection): WeComCardItem[] {
  const items: WeComCardItem[] = [];
  if (section.kind !== 'summary') {
    items.push({ type: 'hr' });
    items.push({
      type: 'text',
      text: section.title,
      font_size: wecomFontSize('sm'),
      color: wecomToneColor(section.tone),
      bold: true,
    });
  }
  for (const field of section.fields) {
    items.push(fieldItem(field));
  }
  section.nodes.forEach((node, index) => {
    items.push(nodeItem(node, index));
    for (const field of node.fields) {
      items.push(fieldItem(field));
    }
  });
  if (section.collapsed > 0) {
    items.push({
      type: 'text',
      text: `还有 ${section.collapsed} 个节点`,
      font_size: wecomFontSize('xs'),
      color: wecomToneColor('textMuted'),
    });
  }
  return items;
}

/**
 * CardBody → 企业微信模板卡片。
 *
 * 企微模板卡片没有「段落」概念，所以段落被降级成「分隔项 + 段落标题 + 字段行」。
 * 折叠计数渲染成「还有 N 个节点」，让被折叠的部分仍然可见。
 */
export function toWeComTemplateCard(body: CardBody): WeComTemplateCard {
  const items: WeComCardItem[] = [];
  for (const section of body.sections) {
    items.push(...sectionItems(section));
  }
  if (body.footer !== undefined) {
    items.push({ type: 'hr' });
    items.push({
      type: 'text',
      text: body.footer.text,
      font_size: wecomFontSize('xs'),
      color: wecomToneColor('textMuted'),
    });
  }

  const card: WeComTemplateCard = {
    card_type: 'text',
    main_title: {
      title: body.header.title,
      desc: body.header.subtitle === '' ? undefined : body.header.subtitle,
    },
    horizontal_content_list: items,
    action_menu: body.actions.map((action) => {
      const style = WECOM_ACTION_STYLE[action.kind];
      return {
        type: 'button',
        text: action.label,
        key: action.id,
        ...(style === undefined ? {} : { style }),
      } satisfies WeComActionMenuItem;
    }),
  };
  if (body.header.statusLabel !== '') {
    card.sub_title_text = body.header.statusLabel;
  }
  return card;
}

/** CardBody → 企业微信出站消息。 */
export function toWeComMessage(body: CardBody): WeComMessage {
  return { msgtype: 'template_card', template_card: toWeComTemplateCard(body) };
}

/**
 * 出站限流令牌桶。
 *
 * 企业微信群机器人限流 20 条/分钟，超了直接发会被拒。本桶只管「现在能不能发」，
 * 出站与重投队列在任务 30 落（那时才知道重投该退避多久）。
 *
 * 纯逻辑，不依赖时钟：时间由调用方传入，便于测试。
 */
export type TokenBucketOptions = {
  /** 桶容量（允许的突发条数）。 */
  capacity: number;
  /** 每毫秒补充的令牌数（速率）。 */
  refillPerMs: number;
};

/** 企微群机器人的默认限流：每分钟 20 条。 */
export const WECOM_RATE_LIMIT_PER_MINUTE = 20;

export class TokenBucket {
  private tokens: number;
  private lastRefillMs: number;
  private readonly capacity: number;
  private readonly refillPerMs: number;

  constructor(options: TokenBucketOptions, nowMs: number) {
    this.capacity = options.capacity;
    this.refillPerMs = options.refillPerMs;
    this.tokens = options.capacity;
    this.lastRefillMs = nowMs;
  }

  /** 补充令牌（按经过的时间）。桶满则不再累加。 */
  private refill(nowMs: number): void {
    const elapsed = nowMs - this.lastRefillMs;
    if (elapsed <= 0) {
      return;
    }
    this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.refillPerMs);
    this.lastRefillMs = nowMs;
  }

  /** 当前可发条数（不消耗）。 */
  available(nowMs: number): number {
    this.refill(nowMs);
    return Math.floor(this.tokens);
  }

  /** 取一个令牌；桶空返回 false（调用方据此入重试队列）。 */
  tryAcquire(nowMs: number, cost = 1): boolean {
    this.refill(nowMs);
    if (this.tokens >= cost) {
      this.tokens -= cost;
      return true;
    }
    return false;
  }
}

/**
 * 同批次告警合并。
 *
 * 同一批次被多条记录命中时，群里只发一张卡，其余折叠成「还有 N 个节点」——
 * 否则一次追查能把手术室群刷屏，护士长直接静音。
 *
 * 合并按 `lotKey`（归一化批号）判定同批；合并后重新套用折叠阈值，
 * 合并进来但没展示出来的节点数照样进 `collapsed`，不静默丢。
 */
export type WeComAlert = {
  lotKey: string;
  body: CardBody;
};

/** 合并后追加的说明段落标题。 */
export const MERGE_NOTE_TITLE = '同批次合并';

export function mergeSameLotAlerts(alerts: WeComAlert[]): WeComAlert[] {
  const merged: WeComAlert[] = [];
  /** 每个批次的原始链节点总数（含被折叠的），跨多次合并累计，不重复计数。 */
  const countsByLot = new Map<string, { chainNodes: CardBodyNode[]; total: number }>();
  for (const alert of alerts) {
    const index = indexByLotIndex(merged, alert.lotKey);
    const extraChain = alert.body.sections.find((section) => section.kind === 'chain');
    const extraNodes = extraChain?.nodes ?? [];
    if (index < 0) {
      countsByLot.set(alert.lotKey, { chainNodes: extraNodes, total: extraNodes.length });
      merged.push({ lotKey: alert.lotKey, body: alert.body });
      continue;
    }
    const target = merged[index];
    const counts = countsByLot.get(alert.lotKey);
    if (!target || !counts) {
      continue;
    }
    counts.total += extraNodes.length;
    const kept = counts.chainNodes.slice(0, theme.card.collapseAfter);
    const collapsed = Math.max(0, counts.total - kept.length);
    const sections = target.body.sections
      .filter((section) => section.kind !== 'note' || section.title !== MERGE_NOTE_TITLE)
      .map((section) =>
        section.kind === 'chain' ? { ...section, nodes: kept, collapsed } : section
      );
    const note: CardBodySection = {
      kind: 'note',
      title: MERGE_NOTE_TITLE,
      tone: 'textMuted',
      color: toneColor('textMuted'),
      fields: [
        {
          label: '已合并',
          value: collapsed > 0 ? `还有 ${collapsed} 个节点已折叠` : '1 张同批次卡片',
          tone: 'textMuted',
          color: toneColor('textMuted'),
          background: toneSoftColor('textMuted'),
          emphasis: false,
          mono: false,
          fontSize: 'base',
        },
      ],
      nodes: [],
      collapsed: 0,
    };
    merged[index] = {
      lotKey: target.lotKey,
      body: { ...target.body, sections: [...sections, note] },
    };
  }
  return merged;
}

function indexByLotIndex(merged: readonly WeComAlert[], lotKey: string): number {
  return merged.findIndex((alert) => alert.lotKey === lotKey);
}

/** 企业微信群机器人出站 webhook 环境变量。 */
export const WECOM_WEBHOOK_URL_ENV = 'CF_IM_WEBHOOK_URL';

export type WeComSendResult =
  | { ok: true; status: number; queued: false; attempts: number }
  | { ok: false; code: 'RATE_LIMITED' | 'OUTBOUND_FAILED' | 'DEAD_LETTER'; reason: string; queued: boolean; nextAt: number; attempts: number };

export type WeComRetryEntry = {
  key: string;
  message: WeComMessage;
  attempts: number;
  nextAt: number;
  lastError: string;
};

export type WeComOutboundOptions = {
  webhookUrl?: string;
  fetchImpl?: typeof fetch;
  bucket?: TokenBucket;
  now?: () => number;
  /** 退避基数（毫秒）；实际等待 = backoffMs * 2^(attempts-1)。 */
  backoffMs?: number;
  maxAttempts?: number;
};

/**
 * 企业微信出站客户端：令牌桶限流 + 同批次告警合并 + 失败退避重试队列。
 *
 * 企微群机器人限流 20 条/分钟：超限不硬发，进重试队列；
 * 非 2xx / errcode ≠ 0 / 网络异常同样进队列，退避重试并记录每次尝试，
 * 超过 maxAttempts 落死信（由巡检升级给运维，不静默丢）。
 */
export class WeComOutboundClient {
  private readonly webhookUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly bucket: TokenBucket;
  private readonly now: () => number;
  private readonly backoffMs: number;
  private readonly maxAttempts: number;
  private readonly queue: WeComRetryEntry[] = [];
  private readonly deadLetter: WeComRetryEntry[] = [];
  private readonly attemptLog: Array<{ key: string; attempts: number; at: number; outcome: string }> = [];

  constructor(options: WeComOutboundOptions = {}) {
    const now = options.now ?? (() => Date.now());
    this.now = now;
    this.webhookUrl = (options.webhookUrl ?? process.env[WECOM_WEBHOOK_URL_ENV] ?? '').trim();
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.bucket =
      options.bucket ??
      new TokenBucket(
        {
          capacity: WECOM_RATE_LIMIT_PER_MINUTE,
          refillPerMs: WECOM_RATE_LIMIT_PER_MINUTE / 60000,
        },
        now()
      );
    this.backoffMs = options.backoffMs ?? 3000;
    this.maxAttempts = options.maxAttempts ?? 3;
  }

  getQueue(): readonly WeComRetryEntry[] {
    return [...this.queue];
  }

  getDeadLetter(): readonly WeComRetryEntry[] {
    return [...this.deadLetter];
  }

  getAttemptLog(): readonly { key: string; attempts: number; at: number; outcome: string }[] {
    return [...this.attemptLog];
  }

  private async post(message: WeComMessage): Promise<{ status: number; body: { errcode?: number; errmsg?: string } }> {
    if (this.webhookUrl.length === 0) {
      throw new Error('WEBHOOK_NOT_CONFIGURED: 未配置 CF_IM_WEBHOOK_URL');
    }
    const response = await this.fetchImpl(this.webhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(message),
    });
    const text = await response.text();
    let body: { errcode?: number; errmsg?: string } = {};
    try {
      body = JSON.parse(text) as { errcode?: number; errmsg?: string };
    } catch {
      body = { errmsg: text };
    }
    return { status: response.status, body };
  }

  /** 发送一条消息；限流或失败进重试队列，记录每次尝试。 */
  async send(message: WeComMessage, key = `card-${this.now()}`): Promise<WeComSendResult> {
    const nowMs = this.now();
    if (!this.bucket.tryAcquire(nowMs)) {
      const nextAt = nowMs + 3000;
      this.enqueue(key, message, 0, nextAt, 'RATE_LIMITED: 20 条/分钟令牌桶已空', nowMs);
      return { ok: false, code: 'RATE_LIMITED', reason: '超过 20 条/分钟限流，已入重试队列', queued: true, nextAt, attempts: 0 };
    }
    return this.attemptPost(key, message, 1, nowMs);
  }

  /** 同批次告警合并后逐条出站，返回每张合并卡的结果。 */
  async sendMerged(alerts: WeComAlert[]): Promise<WeComSendResult[]> {
    const merged = mergeSameLotAlerts(alerts);
    const results: WeComSendResult[] = [];
    for (const alert of merged) {
      results.push(await this.send(toWeComMessage(alert.body), `lot:${alert.lotKey}`));
    }
    return results;
  }

  private enqueue(key: string, message: WeComMessage, attempts: number, nextAt: number, lastError: string, at: number): void {
    const existing = this.queue.find((entry) => entry.key === key);
    if (existing) {
      existing.attempts = attempts;
      existing.nextAt = nextAt;
      existing.lastError = lastError;
      existing.message = message;
    } else {
      this.queue.push({ key, message, attempts, nextAt, lastError });
    }
    this.attemptLog.push({ key, attempts, at, outcome: lastError });
  }

  private async attemptPost(key: string, message: WeComMessage, attempts: number, at: number): Promise<WeComSendResult> {
    try {
      const { status, body } = await this.post(message);
      const errcode = body.errcode ?? (status >= 200 && status < 300 ? 0 : status);
      if (status >= 200 && status < 300 && errcode === 0) {
        this.attemptLog.push({ key, attempts, at, outcome: 'OK' });
        return { ok: true, status, queued: false, attempts };
      }
      const reason = `HTTP ${status} errcode=${errcode} ${body.errmsg ?? ''}`.trim();
      const nextAt = at + this.backoffMs * 2 ** Math.max(0, attempts - 1);
      this.enqueue(key, message, attempts, nextAt, reason, at);
      return { ok: false, code: 'OUTBOUND_FAILED', reason, queued: true, nextAt, attempts };
    } catch (err) {
      const reason = `NETWORK_ERROR: ${(err as Error).message}`;
      const nextAt = at + this.backoffMs * 2 ** Math.max(0, attempts - 1);
      this.enqueue(key, message, attempts, nextAt, reason, at);
      return { ok: false, code: 'OUTBOUND_FAILED', reason, queued: true, nextAt, attempts };
    }
  }

  /** 冲刷到期重试条目；超次落死信并返回 OUTBOUND_FAILED。 */
  async flushRetries(limit = 20): Promise<WeComSendResult[]> {
    const nowMs = this.now();
    const due = this.queue.filter((entry) => entry.nextAt <= nowMs).slice(0, limit);
    const results: WeComSendResult[] = [];
    for (const entry of due) {
      if (!this.bucket.tryAcquire(nowMs)) {
        results.push({
          ok: false,
          code: 'RATE_LIMITED',
          reason: '重试令牌桶已空',
          queued: true,
          nextAt: entry.nextAt + 3000,
          attempts: entry.attempts,
        });
        continue;
      }
      const attempts = entry.attempts + 1;
      this.queue.splice(this.queue.indexOf(entry), 1);
      const result = await this.attemptPost(entry.key, entry.message, attempts, nowMs);
      if (!result.ok && result.queued) {
        const updated = this.queue.find((e) => e.key === entry.key);
        if (updated && attempts >= this.maxAttempts) {
          this.queue.splice(this.queue.indexOf(updated), 1);
          this.deadLetter.push({ ...updated, lastError: `超次（${attempts} 次）：${updated.lastError}` });
          results.push({
            ok: false,
            code: 'DEAD_LETTER',
            reason: `已重投 ${this.maxAttempts} 次仍未成功，落死信待运维处理`,
            queued: false,
            nextAt: updated.nextAt,
            attempts,
          });
          continue;
        }
      }
      results.push(result);
    }
    return results;
  }
}
