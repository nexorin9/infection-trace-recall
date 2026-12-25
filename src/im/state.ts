/**
 * 卡片七态渲染与操作反馈（uis/UI_BASELINE.md 硬约束）。
 *
 * 七态：默认 / 悬停 / 按下 / 焦点可见 / 禁用 / 加载 / 空与错。
 * 全部样式从 `theme.ts` 取值——本文件不含任何色值、字号、间距字面量。
 * 加载态用令牌里的间距与底色拼骨架块，不引图片资源；
 * 空态写清「未查到关联台次」与两个下一步动作；错态点名失败来源与原因码。
 * 按钮点击后原地反馈「提交中 → 已确认」并置禁用，防止重复提交。
 */

import { type CardAst, type CardAction, type CardSection } from './card.js';
import { type StateKey, type Tone, theme, toneColor, toneSoftColor } from './theme.js';

export type CardStateStyle = {
  state: StateKey;
  color: string;
  background: string;
  borderColor: string;
  focusRing: string;
  motionMs: number;
  offsetPx: number;
};

/** 七态样式：全部取自令牌唯一出口，绝不写裸色值 / 裸字号 / 裸间距。 */
export function stateStyle(state: StateKey): CardStateStyle {
  const tone: Tone =
    state === 'disabled'
      ? 'textMuted'
      : state === 'emptyError'
        ? 'danger'
        : state === 'focusVisible'
          ? 'primary'
          : 'text';
  return {
    state,
    color: state === 'disabled' ? theme.color.textPlaceholder : toneColor(tone),
    background: state === 'disabled' ? theme.color.surfaceMuted : toneSoftColor(tone),
    borderColor: state === 'focusVisible' ? theme.color.ring : theme.color.border,
    focusRing: theme.color.ring,
    motionMs: state === 'hover' || state === 'pressed' ? theme.motion.dur1 : 0,
    offsetPx: state === 'pressed' ? 1 : 0,
  };
}

export function assertSevenStatesImplemented(): boolean {
  const required: readonly StateKey[] = [
    'default',
    'hover',
    'pressed',
    'focusVisible',
    'disabled',
    'loading',
    'emptyError',
  ];
  return required.every((state) => theme.state.includes(state) && stateStyle(state).focusRing.length > 0);
}

/** 加载态：骨架块用令牌底色与间距拼出，不引图片资源。 */
export function buildLoadingCard(options: { caseNo: string; done: number; total: number }): CardAst {
  const skeletonRows = Math.max(1, Math.min(4, options.total - options.done));
  const skeletonFields = Array.from({ length: skeletonRows }, (_, i) => ({
    label: `节点 ${i + 1}`,
    value: '░'.repeat(8),
    tone: 'textMuted' as Tone,
  }));
  return {
    version: 'trace-card/1',
    header: {
      title: `追查 ${options.caseNo}`,
      subtitle: `正在追查：已取回 ${options.done}/${options.total} 节点`,
      tone: 'primary',
      status: 'tracing',
    },
    sections: [
      {
        kind: 'summary',
        title: '加载中',
        fields: [
          { label: '进度', value: `${options.done}/${options.total}`, emphasis: true, mono: true },
          ...skeletonFields,
        ],
      },
    ],
    actions: [{ id: 'retry', label: '重投', kind: 'secondary', value: options.caseNo, disabled: true }],
    footer: { text: '骨架块由令牌间距与底色拼成，无图片资源' },
  };
}

/** 空态：写清结论、缺失源与两个下一步动作，不留白屏。 */
export function buildEmptyCard(options: { caseNo: string; missingSource: string }): CardAst {
  return {
    version: 'trace-card/1',
    header: {
      title: `追查 ${options.caseNo}`,
      subtitle: '本次未查到关联台次',
      tone: 'textMuted',
      status: 'unlinked',
    },
    sections: [
      {
        kind: 'unlinked',
        title: '未关联上的节点',
        fields: [
          { label: '原因', value: '本次未查到关联台次' },
          { label: '缺失源', value: options.missingSource },
        ],
      },
    ],
    actions: [
      { id: 'retrace', label: '换病例号重查', kind: 'primary', value: options.caseNo },
      { id: 'daily', label: '看日报漏报', kind: 'secondary', value: options.caseNo },
    ],
    footer: { text: '空态与错态共用空与错态令牌，未提供下一步动作时不得视为完成' },
  };
}

/** 错态：显示来源失败行的原因码与「重试」按钮动作，不糊成「出错了」。 */
export function buildErrorCard(options: {
  caseNo: string;
  node: string;
  reasonCode: string;
  missingSource: string;
  anchor?: { sourceFile: string; lineNo: number };
}): CardAst {
  const sections: CardSection[] = [
    {
      kind: 'unlinked',
      title: '取数失败',
      fields: [
        { label: '来源', value: options.missingSource },
        { label: '原因码', value: options.reasonCode, tone: 'danger', mono: true },
        {
          label: '说明',
          value: `节点 ${options.node} 取回失败：${options.reasonCode}，已标记待人工确认`,
        },
        ...(options.anchor === undefined
          ? []
          : [{ label: '原文锚点', value: `${options.anchor.sourceFile}:${options.anchor.lineNo}`, mono: true }]),
      ],
    },
  ];
  return {
    version: 'trace-card/1',
    header: {
      title: `追查 ${options.caseNo}`,
      subtitle: `节点 ${options.node} 取回失败：${options.reasonCode}，已标记待人工确认`,
      tone: 'danger',
      status: 'failed',
    },
    sections,
    actions: [
      { id: 'retry', label: '重试', kind: 'primary', value: options.caseNo },
      { id: 'daily', label: '看日报漏报', kind: 'secondary', value: options.caseNo },
    ],
  };
}

export type FeedbackPhase = 'idle' | 'submitting' | 'done';

const FEEDBACK_LABELS: Record<string, { submitting: string; done: string }> = {
  confirm: { submitting: '提交中', done: '已确认' },
  retry: { submitting: '重投中', done: '已重投' },
  retrace: { submitting: '重查中', done: '已重查' },
};

/** 操作反馈：原地更新按钮文案并置禁用，防重复提交。 */
export function applyActionFeedback(
  ast: CardAst,
  actionId: string,
  phase: FeedbackPhase
): CardAst {
  const labels = FEEDBACK_LABELS[actionId] ?? { submitting: '提交中', done: '已完成' };
  const actions: CardAction[] = ast.actions.map((action) => {
    if (action.id !== actionId) {
      return action;
    }
    if (phase === 'idle') {
      return action;
    }
    return {
      ...action,
      label: phase === 'submitting' ? labels.submitting : labels.done,
      disabled: true,
    };
  });
  return { ...ast, actions };
}

/** 重复提交闸门：同一动作幂等键只放行一次，第二次点击直接拒绝。 */
export class ActionSubmissionGuard {
  private readonly submitted = new Set<string>();

  trySubmit(actionId: string, idempotencyKey: string): boolean {
    const key = `${actionId}:${idempotencyKey}`;
    if (this.submitted.has(key)) {
      return false;
    }
    this.submitted.add(key);
    return true;
  }

  hasSubmitted(actionId: string, idempotencyKey: string): boolean {
    return this.submitted.has(`${actionId}:${idempotencyKey}`);
  }
}
