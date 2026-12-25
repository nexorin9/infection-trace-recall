/**
 * 卡片设计令牌的唯一出口。
 *
 * 为什么令牌要单独一层：本产品的「界面」是 IM 卡片（企业微信 template_card / 飞书交互卡片），
 * 没有浏览器 DOM，也没有 `.css` 文件可以随手改一处。样式如果散落在各 adapter 里，
 * 三周后护士长收到的卡片和设计稿对不上，且没人说得清哪个是准的。
 * 所以规矩是：**产品代码只从本模块取值**，任何颜色 / 字号 / 间距 / 时长都不许在别处写死。
 *
 * 真源与出口的分工：
 * - `src/im/tokens.json` 是**机器可读真源**（人可审、工具可读、CI 可比对）；
 * - 本模块是它的**唯一出口**（typed、分组、附派生量），业务代码不直接 `import` JSON。
 * 两者的键集合一致性由 `tests/theme.test.ts` 守住；`design-system/` 下的评审副本由
 * `scripts/gen-tokens.mjs` 从真源生成，不手写。
 *
 * 取值依据（硬约束 `uis/UI_BASELINE.md`，冲突时以基线为准；具体色值见
 * `src/im/tokens.json` 与 `docs/DESIGN.md`，本文件只引键名不抄色值）：
 * - 中性层先行：页面底 `bg`、卡片面 `surface`、分隔线 `border`、正文 `text`
 *   （不用纯黑）、次要文字 `textMuted`、占位 `textPlaceholder`；
 * - 主色一个：`primary` 深靛（饱和度远低于 60%），只用于主按钮、选中态与关键数字；
 * - 语义四色齐备：`danger` / `warning` / `success` / `info`，
 *   每色配一个 `Soft` 底色版（卡片里做行底纹，不做大面积背景）；
 * - 字号阶梯基数 14（不是 16）：11 / 12 / 13 / 14 / 16 / 20 / 26 / 32，正文不小于 12；
 * - 间距 4 基数 8 主格；圆角 4 / 6 / 10；阴影只三级（卡片 / 浮层 / 模态）；
 * - 动效只有四档 120 / 180 / 240 / 320ms，超过三处使用点即为装饰。
 *
 * 机制同构说明（源产品 → 本产品）：
 * 源产品的批量状态接口把每个 agent 的状态（或 Outcome）包成一条 bundle entry，
 * 逐条列出成功与失败（`packages/server/src/fhir/operations/agentbulkstatus.ts`）。
 * 本产品把每个追查节点的状态包成一条卡片状态行，状态分类同样由**一张表**约束
 * （`status` 组），不允许某个 adapter 自己发明一种状态名或一种颜色。
 */

import tokenData from './tokens.json' with { type: 'json' };

/** 语义色调色名：指向 `color` 组里的具体色键。 */
export type Tone = 'primary' | 'danger' | 'warning' | 'success' | 'info' | 'text' | 'textMuted';

/** 卡片状态键（追查节点的对外状态）。 */
export type StatusKey = 'linked' | 'pending' | 'unlinked' | 'failed' | 'tracing';

/** 交互态键（七态齐备）。 */
export type StateKey =
  | 'default'
  | 'hover'
  | 'pressed'
  | 'focusVisible'
  | 'disabled'
  | 'loading'
  | 'emptyError';

export type FontSizeKey = '2xs' | 'xs' | 'sm' | 'base' | 'lg' | 'xl' | '2xl' | '3xl';

export type ColorKey =
  | 'bg'
  | 'surface'
  | 'surfaceMuted'
  | 'border'
  | 'borderStrong'
  | 'text'
  | 'textMuted'
  | 'textPlaceholder'
  | 'primary'
  | 'primarySoft'
  | 'onPrimary'
  | 'danger'
  | 'dangerSoft'
  | 'warning'
  | 'warningSoft'
  | 'success'
  | 'successSoft'
  | 'info'
  | 'infoSoft'
  | 'ring';

/** 令牌分组名。`theme` 的顶层键与本表一一对应。 */
export const TOKEN_GROUPS = [
  'meta',
  'color',
  'fontFamily',
  'fontSize',
  'fontWeight',
  'lineHeight',
  'space',
  'radius',
  'shadow',
  'motion',
  'iconSize',
  'rowHeight',
  'state',
  'status',
  'card',
] as const;

export type TokenGroup = (typeof TOKEN_GROUPS)[number];

/** 机器可读真源（`src/im/tokens.json`）。本模块不重新定义任何色值。 */
export const TOKENS = tokenData as unknown as {
  meta: {
    product: string;
    slug: string;
    tokenVersion: string;
    baseline: string;
    deliveryForm: string;
    note: string;
  };
  color: Record<ColorKey, string>;
  fontFamily: { sans: string; mono: string };
  fontSize: Record<FontSizeKey, number>;
  fontWeight: { regular: number; medium: number; semibold: number };
  lineHeight: { tight: number; normal: number; dense: number; numeric: number };
  space: Record<string, number>;
  radius: { sm: number; md: number; lg: number };
  shadow: { 1: string; 2: string; 3: string };
  motion: {
    dur1: number;
    dur2: number;
    dur3: number;
    dur4: number;
    easeIn: string;
    easeOut: string;
    easeInOut: string;
  };
  iconSize: { sm: number; md: number; lg: number };
  rowHeight: { compact: number; standard: number; clickable: number };
  state: StateKey[];
  status: Record<StatusKey, { label: string; tone: Tone; icon: string }>;
  card: { maxFieldRows: number; collapseAfter: number; titleRows: number; actionRows: number };
};

/**
 * 分组后的令牌视图。业务代码一律从这里取值，不直接碰 `TOKENS`。
 * 顶层键与 `TOKEN_GROUPS` 一致（由 `tests/theme.test.ts` 断言）。
 */
export const theme = {
  meta: TOKENS.meta,
  color: TOKENS.color,
  fontFamily: TOKENS.fontFamily,
  fontSize: TOKENS.fontSize,
  fontWeight: TOKENS.fontWeight,
  lineHeight: TOKENS.lineHeight,
  space: TOKENS.space,
  radius: TOKENS.radius,
  shadow: TOKENS.shadow,
  motion: TOKENS.motion,
  iconSize: TOKENS.iconSize,
  rowHeight: TOKENS.rowHeight,
  state: TOKENS.state,
  status: TOKENS.status,
  card: TOKENS.card,
} as const;

/** rem 换算基准：浏览器根字号固定 16px，正文令牌 14px 即 0.875rem。 */
export const REM_BASE_PX = 16;

/** px → rem（保留至多 4 位小数，去掉尾零）。服务端日志页用 rem，IM 卡片用 px。 */
export function toRem(px: number): string {
  return `${Number((px / REM_BASE_PX).toFixed(4))}rem`;
}

/** 字号阶梯的 rem 版本。 */
export const fontSizeRem: Record<FontSizeKey, string> = Object.fromEntries(
  (Object.keys(TOKENS.fontSize) as FontSizeKey[]).map((key) => [key, toRem(TOKENS.fontSize[key])])
) as Record<FontSizeKey, string>;

/** 间距栅格的 rem 版本。 */
export const spaceRem: Record<string, string> = Object.fromEntries(
  Object.entries(TOKENS.space).map(([key, px]) => [key, toRem(px)])
);

/** 动效时长的 CSS 写法。 */
export function durationMs(key: 'dur1' | 'dur2' | 'dur3' | 'dur4'): string {
  return `${TOKENS.motion[key]}ms`;
}

/**
 * 语义色 → 色值。状态行取色一律走这里，不允许 adapter 里直接写十六进制。
 */
export function toneColor(tone: Tone): string {
  switch (tone) {
    case 'primary':
      return TOKENS.color.primary;
    case 'danger':
      return TOKENS.color.danger;
    case 'warning':
      return TOKENS.color.warning;
    case 'success':
      return TOKENS.color.success;
    case 'info':
      return TOKENS.color.info;
    case 'text':
      return TOKENS.color.text;
    case 'textMuted':
      return TOKENS.color.textMuted;
  }
}

/**
 * 状态 → 语义色底色版（Soft 组）。卡片里状态行用底色版做浅底纹，
 * 不用饱和色块压字——低对比是消息流里最常见的可读性事故。
 */
export function toneSoftColor(tone: Tone): string {
  switch (tone) {
    case 'primary':
      return TOKENS.color.primarySoft;
    case 'danger':
      return TOKENS.color.dangerSoft;
    case 'warning':
      return TOKENS.color.warningSoft;
    case 'success':
      return TOKENS.color.successSoft;
    case 'info':
      return TOKENS.color.infoSoft;
    case 'text':
    case 'textMuted':
      return TOKENS.color.surfaceMuted;
  }
}

/** 状态 → 图标名（Lucide 图标名，SVG path 在 IM 层解析，emoji 不得作图标）。 */
export function statusIcon(status: StatusKey): string {
  return TOKENS.status[status].icon;
}

/** 状态 → 中文标签。状态必须同时有颜色、图标与文字，三者缺一不可。 */
export function statusLabel(status: StatusKey): string {
  return TOKENS.status[status].label;
}

/** 令牌路径 → CSS 自定义属性名（服务端日志页与设计稿对照用）。 */
export function cssVar(path: string): string {
  return `--${path
    .replace(/\./gu, '-')
    .replace(/([A-Z])/gu, '-$1')
    .toLowerCase()}`;
}
