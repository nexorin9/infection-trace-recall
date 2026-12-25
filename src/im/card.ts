/**
 * 平台无关的卡片 AST，以及 AST → 平台无关结构体（CardBody）的纯渲染函数。
 *
 * 为什么先有一层「平台无关」：
 * 院里的 IM 有两套——企业微信群机器人与飞书群机器人——两边的卡片字段结构完全不一样
 * （企微是 `template_card` 的 `main_title` / `horizontal_content_list` / `action_menu`，
 * 飞书是 `header` + `elements` + `action`）。如果追查逻辑直接往平台字段里塞，
 * 每加一个平台就得把追查逻辑重写一遍，两边的卡片还会悄悄长得不一样，
 * 护士长在两个群里看到的不是同一件事。
 *
 * 所以分三层，各层只做一件事：
 * - **Card AST**（本文件的类型）：业务侧描述「这张卡片要说什么」，不含任何平台字段名；
 * - **CardBody**（本文件的结构体）：把 AST 里的状态、语义色、图标名、字号、间距
 *   全部解析成令牌取值，两平台 adapter 共用同一份，保证两边的卡片语义等价；
 * - **平台 adapter**（`wecom.ts` / `feishu.ts`）：只做「CardBody → 平台字段名」��映射。
 *
 * 机制同构说明（源产品 → 本产品）：
 * 源产品的 `Channel` 抽象把「往哪发、怎么发」与「发什么内容」分开
 * （`packages/agent/src/channel.ts` 的 `Channel{start,stop,sendToRemote,reloadConfig}`），
 * `getChannelType()` 按地址前缀分派到不同实现。本产品同构：一份 CardBody 分派到
 * 不同 IM 平台 adapter，**内容只写一遍，平台差异只写在 adapter 里**。
 *
 * 令牌纪律：本文件不含任何色值、字号、间距的字面量——全部走 `theme.ts` 的唯一出口。
 * 颜色不单独承载含义：状态一律「文字标签 + 图标名 + 语义色」三重编码。
 */

import type { EvidenceAnchor } from '../keys/evidence.js';
import {
  type FontSizeKey,
  type StatusKey,
  type Tone,
  statusIcon,
  statusLabel,
  theme,
  toneColor,
  toneSoftColor,
} from './theme.js';

/** 卡片段落种类。段落种类决定默认语义色与两平台的呈现方式。 */
export type CardSectionKind = 'summary' | 'chain' | 'unlinked' | 'candidates' | 'note';

/** 一行字段。`tone` 缺省走中性文字色，`emphasis` 表示这是卡片里的关键数字。 */
export type CardField = {
  label: string;
  value: string;
  tone?: Tone;
  emphasis?: boolean;
  mono?: boolean;
};

/**
 * 卡片里的原文锚点。
 *
 * 只带「哪个文件的第几行」，不带原文行本身——卡片要进 IM 消息流，塞整行台账原文
 * 会把消息撑爆。护士长点「看原文」时，由服务端按锚点回放那一行（`keys/evidence.ts`）。
 */
export type CardAnchor = {
  sourceFile: string;
  lineNo: number;
};

/** 溯源链上的一个节点（病例 / 台次 / 批次 / 同批台次）。 */
export type CardNode = {
  key: string;
  title: string;
  subtitle?: string;
  status: StatusKey;
  fields: CardField[];
  anchor?: CardAnchor;
};

/** 卡片的一个段落。 */
export type CardSection = {
  kind: CardSectionKind;
  title: string;
  tone?: Tone;
  fields?: CardField[];
  nodes?: CardNode[];
};

/** 动作按钮的语义。`primary` 全卡最多一个（一屏一个主角）。 */
export type CardActionKind = 'primary' | 'secondary' | 'danger';

/** 动作按钮。`value` 是按钮回调时带回来的业务参数（病例号 / 条目号）。 */
export type CardAction = {
  id: string;
  label: string;
  kind: CardActionKind;
  value: string;
  disabled?: boolean;
};

/** 平台无关的卡片 AST。 */
export type CardAst = {
  /** 卡片结构版本，随卡片落库，便于事后解释「当时那张卡长什么样」。 */
  version: string;
  header: {
    title: string;
    subtitle?: string;
    tone?: Tone;
    status?: StatusKey;
  };
  sections: CardSection[];
  actions: CardAction[];
  footer?: { text: string };
};

/** 解析后的字段行：语义色已落成具体色值，字号已落成具体档位。 */
export type CardBodyField = {
  label: string;
  value: string;
  tone: Tone;
  color: string;
  background: string;
  emphasis: boolean;
  mono: boolean;
  fontSize: FontSizeKey;
};

/** 解析后的节点：状态已落成「文字标签 + 图标名 + 语义色 + 浅底」。 */
export type CardBodyNode = {
  key: string;
  title: string;
  subtitle: string;
  status: StatusKey;
  statusLabel: string;
  statusIcon: string;
  tone: Tone;
  color: string;
  background: string;
  fields: CardBodyField[];
  anchor?: CardAnchor;
};

/** 解析后的段落。 */
export type CardBodySection = {
  kind: CardSectionKind;
  title: string;
  tone: Tone;
  color: string;
  fields: CardBodyField[];
  nodes: CardBodyNode[];
  /** 被折叠掉的条目数（折叠阈值来自令牌 `card.collapseAfter`）。 */
  collapsed: number;
};

/** 解析后的卡片体：两平台 adapter 的共同输入。 */
export type CardBody = {
  version: string;
  header: {
    title: string;
    subtitle: string;
    tone: Tone;
    color: string;
    background: string;
    status: StatusKey | '';
    statusLabel: string;
    statusIcon: string;
  };
  sections: CardBodySection[];
  actions: CardAction[];
  footer?: { text: string };
  /** 版式尺寸，全部取自令牌。IM 客户端多数不收这些值，留着给服务端日志页与设计稿对照。 */
  layout: {
    sectionGapPx: number;
    itemGapPx: number;
    titleFontSizePx: number;
    bodyFontSizePx: number;
    radiusPx: number;
  };
};

/** 段落种类的默认语义色。adapter 不得自己发明段落颜色。 */
const SECTION_TONE: Record<CardSectionKind, Tone> = {
  summary: 'primary',
  chain: 'text',
  unlinked: 'textMuted',
  candidates: 'warning',
  note: 'textMuted',
};

/** 关键数字的字号档位（唯一主角，比正文大一档）。 */
const EMPHASIS_FONT_SIZE: FontSizeKey = 'xl';
/** 普通字段行的字号档位。 */
const BODY_FONT_SIZE: FontSizeKey = 'base';

/**
 * 取间距令牌。令牌缺键时直接报错，不给默认值——
 * 静默回落成 0 会让卡片塌成一坨，而塌掉的卡片没人会报警。
 */
export function spaceToken(key: string): number {
  const value = theme.space[key];
  if (value === undefined) {
    throw new Error(`UNKNOWN_SPACE_TOKEN: ${key}`);
  }
  return value;
}

/** 完整证据锚点 → 卡片锚点（只留定位信息，原文行不进卡片）。 */
export function toCardAnchor(anchor: EvidenceAnchor): CardAnchor {
  return { sourceFile: anchor.sourceFile, lineNo: anchor.lineNo };
}

/**
 * 字段的语义色归属。
 *
 * 规则只有一条：**明细不自带颜色，跟着它所在的语义走**——
 * - 段落级字段跟段落色（结论段的关键数字因此落在主色上，是卡片的主角）；
 * - 节点明细默认跟段落色，但**异常节点例外**：取回失败跟 danger、待人工确认跟 warning，
 *   否则「原因码：SOURCE_UNAVAILABLE」这种最该被看见的信息会灰在角落里。
 */
function fieldTone(field: CardField, inherited: Tone): Tone {
  return field.tone ?? inherited;
}

/** 节点明细的继承色：异常节点跟随自身状态色，正常节点跟段落色。 */
function nodeFieldTone(node: CardNode, sectionTone: Tone): Tone {
  if (node.status === 'failed') {
    return 'danger';
  }
  if (node.status === 'pending') {
    return 'warning';
  }
  return sectionTone;
}

function renderField(field: CardField, inherited: Tone): CardBodyField {
  const tone = fieldTone(field, inherited);
  const emphasis = field.emphasis === true;
  return {
    label: field.label,
    value: field.value,
    tone,
    color: toneColor(tone),
    background: toneSoftColor(tone),
    emphasis,
    mono: field.mono === true,
    fontSize: emphasis ? EMPHASIS_FONT_SIZE : BODY_FONT_SIZE,
  };
}

function renderNode(node: CardNode, sectionTone: Tone): CardBodyNode {
  // 节点的语义色由状态决定，adapter 不得覆盖——状态色必须全卡一致。
  const tone = theme.status[node.status].tone;
  const detailTone = nodeFieldTone(node, sectionTone);
  return {
    key: node.key,
    title: node.title,
    subtitle: node.subtitle ?? '',
    status: node.status,
    statusLabel: statusLabel(node.status),
    statusIcon: statusIcon(node.status),
    tone,
    color: toneColor(tone),
    background: toneSoftColor(tone),
    fields: node.fields.map((field) => renderField(field, detailTone)),
    anchor: node.anchor,
  };
}

function renderSection(section: CardSection): CardBodySection {
  const tone = section.tone ?? SECTION_TONE[section.kind];
  const allFields = (section.fields ?? []).map((field) => renderField(field, tone));
  const allNodes = (section.nodes ?? []).map((node) => renderNode(node, tone));

  // 折叠规则：链上节点超过 `card.collapseAfter` 就折叠尾部，计数留给 adapter 渲染成
  //「还有 N 个节点」——不让节点凭空消失（消失了院感专职会误以为「没有关联」）。
  const collapsed = Math.max(0, allNodes.length - theme.card.collapseAfter);
  const keptNodes = allNodes.slice(0, theme.card.collapseAfter);

  // 字段行上限：段落级字段先占额度，节点字段按顺序补，超出的截断并计数。
  const maxRows = theme.card.maxFieldRows;
  const keptFields = allFields.slice(0, maxRows);
  let rows = keptFields.length;
  let truncatedRows = allFields.length - keptFields.length;
  const nodes = keptNodes.map((node) => {
    const room = Math.max(0, maxRows - rows);
    const fields = node.fields.slice(0, room);
    truncatedRows += node.fields.length - fields.length;
    rows += fields.length;
    return { ...node, fields };
  });

  return {
    kind: section.kind,
    title: section.title,
    tone,
    color: toneColor(tone),
    fields: keptFields,
    nodes,
    collapsed: collapsed + truncatedRows,
  };
}

/**
 * AST → 平台无关结构体。纯函数：不改入参，同一入参两次渲染结果逐字段相同。
 *
 * 这是两平台 adapter 的共同上游——先解析一次状态与语义色，再分派到平台字段名。
 */
export function renderCard(ast: CardAst): CardBody {
  const headerTone = ast.header.tone ?? 'primary';
  const headerStatus = ast.header.status;
  return {
    version: ast.version,
    header: {
      title: ast.header.title,
      subtitle: ast.header.subtitle ?? '',
      tone: headerTone,
      color: toneColor(headerTone),
      background: toneSoftColor(headerTone),
      status: headerStatus ?? '',
      statusLabel: headerStatus === undefined ? '' : statusLabel(headerStatus),
      statusIcon: headerStatus === undefined ? '' : statusIcon(headerStatus),
    },
    sections: ast.sections.map(renderSection),
    actions: ast.actions.map((action) => ({ ...action })),
    footer: ast.footer === undefined ? undefined : { text: ast.footer.text },
    layout: {
      sectionGapPx: spaceToken('4'),
      itemGapPx: spaceToken('2'),
      titleFontSizePx: theme.fontSize['2xl'],
      bodyFontSizePx: theme.fontSize.base,
      radiusPx: theme.radius.md,
    },
  };
}

/** 卡片的语义统计：两平台等价性断言用同一把尺子量。 */
export function summarizeCard(body: CardBody): {
  sectionCount: number;
  nodeCount: number;
  fieldCount: number;
  actionCount: number;
  collapsedCount: number;
} {
  const nodeCount = body.sections.reduce((sum, section) => sum + section.nodes.length, 0);
  const fieldCount = body.sections.reduce(
    (sum, section) => sum + section.fields.length + section.nodes.reduce((n, node) => n + node.fields.length, 0),
    0
  );
  const collapsedCount = body.sections.reduce((sum, section) => sum + section.collapsed, 0);
  return {
    sectionCount: body.sections.length,
    nodeCount,
    fieldCount,
    actionCount: body.actions.length,
    collapsedCount,
  };
}
