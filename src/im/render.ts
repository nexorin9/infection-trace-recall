/**
 * 溯源链 → 卡片 AST 的最小实现（IM 侧）。
 *
 * 这一层只做「把追查结果摆成一张卡」的骨架：段落顺序、字段行、动作位。
 * **节点原文锚点在这里留空**——锚点要由业务侧（任务 24 的 `src/trace/render.ts`）
 * 从判定结果带出来，那里才知道每条结论对应台账的哪一行。
 * 本层若自己去猜锚点，就会出现「卡片上写着这批用于某台次，点开却是另一行」。
 *
 * 卡片的信息层级（`docs/DESIGN.md`）：
 * ① 标题区 → ② 结论区（唯一主角） → ③ 溯源区（病例 → 台次 → 批次 → 同批台次）→ ④ 动作区。
 * 段落种类固定三段：关联结论 / 未关联上的节点 / 待人工确认的候选——
 * 三段都不允许是空壳，缺内容也要显式写出来。
 */

import {
  type CardAction,
  type CardAst,
  type CardField,
  type CardNode,
  type CardSection,
  type CardBody,
  renderCard,
} from './card.js';
import { type StatusKey, type Tone } from './theme.js';

/** 溯源链节点的输入（业务侧给什么，卡片层摆什么）。 */
export type TraceNodeInput = {
  key: string;
  title: string;
  subtitle?: string;
  status: StatusKey;
  fields?: CardField[];
};

/** 追查结果的卡片输入。 */
export type TraceCardInput = {
  /** 病例号，用于标题与回调参数。 */
  caseNo: string;
  /** 一句话结论（卡片主角）。 */
  conclusion: string;
  /** 关键数字（例：追到 N 次台次 · 同批另涉 M 台 · 共 K 人）。 */
  headline?: CardField[];
  /** 溯源链：病例 → 台次 → 批次 → 同批台次。 */
  chain: TraceNodeInput[];
  /** 未关联上的节点（取不到 / 编码不匹配 / 台次缺失），必须显式列出。 */
  unlinked?: TraceNodeInput[];
  /** 待人工确认的候选（基数歧义），只列候选不判定。 */
  candidates?: TraceNodeInput[];
  /** 动作按钮（逐条确认 / 重投 / 看日报）。 */
  actions?: CardAction[];
  /** 卡片脚注（口径版本、生成时间等）。 */
  footer?: string;
};

function toNode(node: TraceNodeInput): CardNode {
  // 锚点字段留空：业务任务填。这里不猜。
  return {
    key: node.key,
    title: node.title,
    ...(node.subtitle === undefined ? {} : { subtitle: node.subtitle }),
    status: node.status,
    fields: node.fields ?? [],
  };
}

/**
 * 追查结果 → 卡片 AST。
 *
 * 段落顺序固定：结论 → 溯源链 → 未关联上的节点 → 待人工确认的候选。
 * 后两段没有内容时**不生成空段**（空段在群里就是一块白板），但缺失这件事
 * 由调用方通过 footer 或动作位表达，不靠留白。
 */
export function buildTraceCardAst(input: TraceCardInput): CardAst {
  const sections: CardSection[] = [];

  if (input.headline !== undefined && input.headline.length > 0) {
    sections.push({
      kind: 'summary',
      title: '结论',
      fields: input.headline,
    });
  }

  if (input.chain.length > 0) {
    sections.push({
      kind: 'chain',
      title: '溯源链',
      nodes: input.chain.map(toNode),
    });
  }

  if (input.unlinked !== undefined && input.unlinked.length > 0) {
    sections.push({
      kind: 'unlinked',
      title: '未关联上的节点',
      nodes: input.unlinked.map(toNode),
    });
  }

  if (input.candidates !== undefined && input.candidates.length > 0) {
    sections.push({
      kind: 'candidates',
      title: '待人工确认的候选',
      nodes: input.candidates.map(toNode),
    });
  }

  return {
    version: 'trace-card/1',
    header: {
      title: `追查 ${input.caseNo}`,
      subtitle: input.conclusion,
      tone: 'primary',
      status: 'tracing',
    },
    sections,
    actions: input.actions ?? [],
    ...(input.footer === undefined ? {} : { footer: { text: input.footer } }),
  };
}

/**
 * 追查结果 → 平台无关结构体。
 *
 * 与 `buildTraceCardAst` + `renderCard` 等价，但作为一条命令给调用方用：
 * 「拿到追查结果，出一张能发给护士长的卡」只需要这一个函数。
 */
export function renderTraceCard(input: TraceCardInput): CardBody {
  return renderCard(buildTraceCardAst(input));
}

/**
 * 段落缺省语义色查询（给调用方拼自定义段落用）。
 *
 * 段落颜色只有一个真源：`card.ts` 里的段落默认色表。这里只做转发，
 * 免得调用方自己写一张表，两边对不上。
 */
export function sectionToneFor(kind: CardSection['kind']): Tone {
  const map: Record<CardSection['kind'], Tone> = {
    summary: 'primary',
    chain: 'text',
    unlinked: 'textMuted',
    candidates: 'warning',
    note: 'textMuted',
  };
  return map[kind];
}
